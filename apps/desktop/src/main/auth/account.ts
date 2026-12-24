import { randomUUID } from "node:crypto";
import type { DesktopOutput } from "@scrubjay/core";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { UserError } from "../bridge.ts";
import {
	authorize,
	createOpenAI,
	type Provider,
	stillWanted,
} from "./openai.ts";
import type { createStore } from "./store.ts";

/**
 * The server this build talks to, or null. It comes from MAIN_VITE_SUPABASE_URL
 * and MAIN_VITE_SUPABASE_KEY, and both must pass: an https URL (http only for
 * 127.0.0.1 or localhost) and a `sb_publishable_` key, never a secret one.
 */
export function readConfig(url: unknown, key: unknown) {
	const config = z
		.object({
			// Plain http only for a local server.
			url: z.union([
				z.url({ protocol: /^https$/ }),
				z.url({ protocol: /^http$/, hostname: /^(127\.0\.0\.1|localhost)$/ }),
			]),
			key: z.string().startsWith("sb_publishable_"),
		})
		.safeParse({ url, key });
	return config.success ? config.data : null;
}

type State = DesktopOutput<"auth.state">;
type Grant = Awaited<ReturnType<typeof authorize>>;

/**
 * The one owner of who is signed in. Signed in means both halves: OpenAI tokens
 * and a Supabase session, and whatever ends one ends both. Anything that changes
 * them takes a turn, and after waiting on the network first checks, inside that
 * turn, that what it waited for is still wanted.
 */
export function createAccount(options: {
	provider: Provider;
	store: ReturnType<typeof createStore>;
	config: ReturnType<typeof readConfig>;
	openBrowser: (url: string) => Promise<void>;
	onChange: (state: State) => void;
}) {
	const { provider, store, config } = options;
	const openai = createOpenAI(provider);
	let attempt: AbortController | null = null;
	let refreshing: Promise<string | null> | null = null;
	let queue: Promise<unknown> = Promise.resolve();
	function turn<T>(work: () => Promise<T>): Promise<T> {
		const done = queue.then(work);
		queue = done.catch(() => {});
		return done;
	}

	const supabase =
		config &&
		createClient(config.url, config.key, {
			global: {
				// A turn waits on sign-in calls, so none may hang.
				fetch: ((input, init) =>
					fetch(
						input,
						String(input).includes("/auth/v1/")
							? { ...init, signal: AbortSignal.timeout(30_000) }
							: init,
					)) as typeof fetch,
			},
			auth: {
				detectSessionInUrl: false,
				storage: {
					getItem: (key: string) => store.read().supabase[key] ?? null,
					setItem: (key: string, value: string) =>
						store.update((s) => ({
							...s,
							supabase: { ...s.supabase, [key]: value },
						})),
					removeItem: (key: string) =>
						store.update((s) => {
							const { [key]: _, ...rest } = s.supabase;
							return { ...s, supabase: rest };
						}, true),
				},
			},
		});

	const hasSession = () => Object.keys(store.read().supabase).length > 0;
	function state(): State {
		const { tokens, registration } = store.read();
		const signedIn = !!tokens && hasSession();
		return {
			signedIn,
			email: signedIn ? (registration?.email ?? null) : null,
		};
	}
	const changed = () => options.onChange(state());

	/**
	 * Forgets both halves. Returns the OpenAI grant left to revoke, and whether
	 * the disk forgot too. Only from inside a turn. Signing out also drops the
	 * hint for the next sign-in.
	 */
	async function end(dropHint = false) {
		const { tokens, registration } = store.read();
		// Offline, this still drops the local session.
		if (hasSession())
			await supabase?.auth.signOut({ scope: "local" }).catch(() => {});
		const removed = await store
			.update(({ tokens: _, ...saved }) => {
				const { idToken, ...kept } = saved.registration ?? { clientId: "" };
				return {
					...saved,
					...(dropHint && saved.registration ? { registration: kept } : {}),
					supabase: {},
				};
			}, true)
			// Memory has forgotten. The disk mustn't remember for the next start.
			.catch(() => store.erase())
			.then(
				() => true,
				() => false,
			);
		const grant =
			tokens && registration
				? { clientId: registration.clientId, refreshToken: tokens.refreshToken }
				: null;
		return { grant, removed };
	}
	/** False if OpenAI never confirmed it. */
	const revoke = async (
		grant: Awaited<ReturnType<typeof end>>["grant"] | undefined,
	) => !grant || openai.revoke(grant.clientId, grant.refreshToken);

	// Supabase ends a session it can no longer renew. It holds its own lock while
	// saying so, hence the timeout; it also says so when `end` signs it out.
	supabase?.auth.onAuthStateChange((event) => {
		if (event !== "SIGNED_OUT") return;
		setTimeout(async () => {
			const ended = await turn(async () =>
				hasSession() || !store.read().tokens ? null : end(),
			);
			await revoke(ended?.grant);
			changed();
		}, 0);
	});

	async function signIn(): Promise<State> {
		if (!supabase) throw new UserError("This build has no server configured.");
		store.check();
		attempt?.abort();
		attempt = new AbortController();
		const { signal } = attempt;
		if (!store.read().hostId)
			await store.update((s) => ({ ...s, hostId: `urn:uuid:${randomUUID()}` }));
		const { hostId = "", registration: known } = store.read();

		const grant = await authorize(provider, {
			hostId,
			clientId: known?.clientId ?? null,
			idTokenHint: known?.idToken ?? null,
			onRegistered: (clientId) =>
				store.update((s) => ({
					...s,
					registration: { ...s.registration, clientId },
				})),
			openBrowser: options.openBrowser,
			signal,
		});
		return turn(async () => {
			let serverSignedIn = false;
			try {
				stillWanted(signal);
				if (known?.subject && known.subject !== grant.subject)
					throw new UserError(
						"That's a different ChatGPT account than the one Scrubjay is linked to.",
					);
				// Only the ID token goes to Supabase, never an OpenAI token.
				const { error } = await supabase.auth.signInWithIdToken({
					provider: "custom:openai",
					token: grant.idToken,
					nonce: grant.rawNonce,
				});
				if (error) throw await refusal(error, grant, !!known?.subject);
				serverSignedIn = true;
				stillWanted(signal);
				await save(grant);
			} catch (failure) {
				// Nothing was kept, so nothing may stay usable.
				if (serverSignedIn) await end();
				await openai.revoke(grant.clientId, grant.refreshToken);
				throw failure;
			}
			changed();
			return state();
		});
	}

	async function refusal(
		error: { message: string; status?: number | undefined },
		{ clientId, subject }: Grant,
		linked: boolean,
	) {
		if (/unacceptable audience/i.test(error.message))
			return new UserError(
				`Your server doesn't know this app yet. Register client id ${clientId} and subject ${subject}, then sign in again.`,
			);
		if (error.status !== 403)
			return new UserError("Your server refused the sign-in.");
		// Let the next try choose another account.
		if (!linked) await store.update(({ registration: _, ...s }) => s);
		return new UserError(
			`This account isn't allowed on your server (subject ${subject}).`,
		);
	}

	const save = (grant: Grant) =>
		store.update((s) => ({
			...s,
			registration: {
				clientId: grant.clientId,
				subject: grant.subject,
				email: grant.email,
				idToken: grant.idToken,
			},
			tokens: {
				accessToken: grant.accessToken,
				refreshToken: grant.refreshToken,
				expiresAt: grant.expiresAt,
			},
		}));

	async function refresh(): Promise<string | null> {
		const { tokens, registration } = store.read();
		if (!tokens || !registration) return null;
		const { clientId, subject } = registration;
		const next = await openai.refresh(clientId, tokens.refreshToken);
		// An ID token we can't verify doesn't replace the hint.
		const identity = next?.idToken
			? await openai.verify(next.idToken, clientId).catch(() => null)
			: null;
		const { token, dropped } = await turn(async () => {
			// Signed out, or in again, while we waited: these belong to nobody.
			const now = store.read().tokens;
			if (now?.refreshToken !== tokens.refreshToken)
				return {
					token: now?.accessToken ?? null,
					dropped: next && { clientId, refreshToken: next.refreshToken },
				};
			if (!next || (identity && identity.sub !== subject)) {
				const { grant: ended } = await end();
				changed();
				return {
					token: null,
					dropped: next ? { clientId, refreshToken: next.refreshToken } : ended,
				};
			}
			const { accessToken, refreshToken, expiresAt, idToken } = next;
			await store.update(
				(s) => ({
					...s,
					registration: identity ? { ...registration, idToken } : registration,
					tokens: { accessToken, refreshToken, expiresAt },
				}),
				true,
			);
			return { token: accessToken, dropped: null };
		});
		await revoke(dropped);
		return token;
	}

	return {
		state,
		signIn,
		cancel() {
			attempt?.abort();
		},
		/**
		 * `revoked` is false if OpenAI never confirmed it, `removed` if the
		 * sign-in may still be saved on this Mac.
		 */
		async signOut() {
			attempt?.abort();
			const { grant, removed } = await turn(() => end(true));
			changed();
			return { revoked: await revoke(grant), removed };
		},
		/** A current OpenAI access token for main's own requests. */
		async accessToken(): Promise<string | null> {
			const { tokens } = store.read();
			if (!tokens || !hasSession()) return null;
			await store.flush();
			if (tokens.expiresAt - Date.now() > 60_000) return tokens.accessToken;
			refreshing ??= refresh().finally(() => {
				refreshing = null;
			});
			return refreshing;
		},
		/** The signed-in client other parts of main read and write with. */
		supabase,
		dispose() {
			attempt?.abort();
			void supabase?.auth.stopAutoRefresh();
		},
	};
}
