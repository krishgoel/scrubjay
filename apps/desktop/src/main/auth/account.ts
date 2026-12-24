import { randomUUID } from "node:crypto";
import type { DesktopOutput } from "@scrubjay/core";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { UserError } from "../bridge.ts";
import { authorize, createOpenAI, type Provider } from "./openai.ts";
import type { createStore, Saved } from "./store.ts";

/** The server this build talks to, or null. Never takes a secret key. */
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

	const supabase =
		config &&
		createClient(config.url, config.key, {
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
						}),
				},
			},
		});

	function state(): State {
		const { tokens, registration, supabase: session } = store.read();
		const signedIn = !!tokens && Object.keys(session).length > 0;
		return {
			signedIn,
			email: signedIn ? (registration?.email ?? null) : null,
		};
	}
	const changed = () => options.onChange(state());
	// Supabase ends a session it can no longer renew.
	supabase?.auth.onAuthStateChange((event) => {
		if (event === "SIGNED_OUT") setTimeout(changed, 0);
	});

	const signedOut = ({ tokens: _, ...saved }: Saved): Saved => saved;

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
		const abandon = () => openai.revoke(grant.clientId, grant.refreshToken);
		if (known?.subject && known.subject !== grant.subject) {
			await abandon();
			throw new UserError(
				"That's a different ChatGPT account than the one Scrubjay is linked to.",
			);
		}

		// Only the ID token goes to Supabase, never an OpenAI token.
		const { error } = await supabase.auth.signInWithIdToken({
			provider: "custom:openai",
			token: grant.idToken,
			nonce: grant.rawNonce,
		});
		if (error) {
			await abandon();
			const { clientId, subject } = grant;
			if (/unacceptable audience/i.test(error.message))
				throw new UserError(
					`Your server doesn't know this app yet. Register client id ${clientId} and subject ${subject}, then sign in again.`,
				);
			if (error.status !== 403)
				throw new UserError("Your server refused the sign-in.");
			// Let the next try choose another account.
			if (!known?.subject) await store.update(({ registration: _, ...s }) => s);
			throw new UserError(
				`This account isn't allowed on your server (subject ${subject}).`,
			);
		}
		if (signal.aborted) {
			await supabase.auth.signOut({ scope: "local" });
			await abandon();
			throw new UserError("Sign-in was cancelled.");
		}
		await store.update((s) => ({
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
		changed();
		return state();
	}

	async function refresh(): Promise<string | null> {
		const { tokens, registration } = store.read();
		if (!tokens || !registration) return null;
		const { clientId, subject } = registration;
		const next = await openai.refresh(clientId, tokens.refreshToken);
		// Signed out, or in again, while we waited: these belong to nobody.
		if (store.read().tokens?.refreshToken !== tokens.refreshToken) {
			if (next) await openai.revoke(clientId, next.refreshToken);
			return store.read().tokens?.accessToken ?? null;
		}
		// An ID token we can't verify doesn't replace the hint.
		const identity = next?.idToken
			? await openai.verify(next.idToken, clientId).catch(() => null)
			: null;
		if (!next || (identity && identity.sub !== subject)) {
			await store.update(signedOut);
			changed();
			return null;
		}
		const { accessToken, refreshToken, expiresAt, idToken } = next;
		await store.update((s) => ({
			...s,
			registration: identity ? { ...registration, idToken } : registration,
			tokens: { accessToken, refreshToken, expiresAt },
		}));
		return accessToken;
	}

	return {
		state,
		signIn,
		cancel() {
			attempt?.abort();
		},
		/** `revoked` is false if OpenAI never confirmed it. */
		async signOut() {
			attempt?.abort();
			const { tokens, registration } = store.read();
			const revoked =
				!tokens || !registration
					? true
					: await openai.revoke(registration.clientId, tokens.refreshToken);
			// Offline, this still drops the local session.
			await supabase?.auth.signOut({ scope: "local" }).catch(() => {});
			await store.update((s) => {
				const { idToken: _, ...kept } = s.registration ?? { clientId: "" };
				return {
					...signedOut(s),
					...(s.registration ? { registration: kept } : {}),
					supabase: {},
				};
			});
			changed();
			return { revoked };
		},
		/** A current OpenAI access token for main's own requests. */
		async accessToken(): Promise<string | null> {
			const { tokens } = store.read();
			if (!tokens) return null;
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
