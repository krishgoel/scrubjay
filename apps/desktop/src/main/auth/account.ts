import { randomUUID } from "node:crypto";
import type { DesktopOutput } from "@scrubjay/core";
import { z } from "zod";
import { UserError } from "../bridge.ts";
import { databaseUrl } from "./database-url.ts";
import {
	authorize,
	createOpenAI,
	type Provider,
	stillWanted,
} from "./openai.ts";
import { SignedOut } from "./signed-out.ts";
import type { Parked, Secrets, Store, Tokens } from "./store.ts";
import { type Config, createServerAuth } from "./supabase.ts";

/**
 * The server this build talks to, or null. It comes from MAIN_VITE_SUPABASE_URL
 * and MAIN_VITE_SUPABASE_KEY, and both must pass: an https URL (http only for
 * 127.0.0.1 or localhost) and a `sb_publishable_` key, never a secret one.
 */
export function readConfig(url: unknown, key: unknown): Config | null {
	const config = z
		.object({
			url: z.union([
				z.url({ protocol: /^https$/ }),
				z.url({ protocol: /^http$/, hostname: /^(127\.0\.0\.1|localhost)$/ }),
			]),
			key: z.string().startsWith("sb_publishable_"),
		})
		.safeParse({ url, key });
	if (!config.success) return null;
	return { ...config.data, url: new URL(config.data.url).origin };
}

type State = DesktopOutput<"auth.state">;
type Half = "openai" | "server";

/**
 * The one owner of the session. `current` is the sign-in in use, or null. After
 * every wait, a result is kept only if `current` is still the sign-in that asked
 * for it. Tokens are renewed only here, and only when someone needs one.
 */
export function createAccount(options: {
	provider: Provider;
	store: Store;
	config: Config | null;
	openBrowser: (url: string) => Promise<void>;
	onChange: (state: State) => void;
}) {
	const { provider, store, config } = options;
	const openai = createOpenAI(provider, giveUp);
	const server = config && createServerAuth(config);
	let current: Secrets | null = store.load();
	/** The sign-in under way in the browser, if any. */
	let attempt: AbortController | null = null;
	/** `current` is ahead of the disk, because a save failed. */
	let unsaved = false;
	/** One renewal for each set of tokens, however many ask. */
	const renewals = new WeakMap<Tokens, Promise<string>>();

	const state = (): State => ({
		signedIn: !!current,
		email: current?.email ?? null,
	});
	const changed = () => options.onChange(state());

	function keep(session: Secrets) {
		try {
			store.save(session);
			unsaved = false;
		} catch {
			unsaved = true;
		}
	}

	/** Revokes both halves. False if either went unconfirmed. */
	async function revoke(grant: Parked) {
		const done = await Promise.all([
			!grant.openai || openai.revoke(grant.clientId, grant.openai.refreshToken),
			!grant.server || (server?.end(grant.server) ?? false),
		]);
		return done.every(Boolean);
	}

	/**
	 * Gives up what was issued and won't be used. It is written down first, so a
	 * quit or a lost connection doesn't leave it alive.
	 */
	async function drop(grant: Parked) {
		let discard = () => {};
		try {
			discard = store.park(grant);
		} catch {
			// Nothing can be saved, so this try is the only one.
		}
		if (await revoke(grant)) discard();
	}

	/** `drop` for an OpenAI grant that never became part of a sign-in. */
	function giveUp(clientId: string, refreshToken: string) {
		return drop({
			clientId,
			email: "",
			openai: { accessToken: "", refreshToken, expiresAt: 0 },
			server: null,
		});
	}

	/**
	 * Signs out: forget, move the secrets aside, tell the windows, and only then
	 * go to the network. What was given up stays on disk until both confirm.
	 */
	function end() {
		const session = current;
		// The file may be behind memory.
		if (session && unsaved) keep(session);
		const behind = unsaved;
		current = null;
		unsaved = false;
		const { removed, discard } = store.retire();
		let parked = () => {};
		if (session && (behind || !discard))
			try {
				parked = store.park(session);
			} catch {
				// Nothing can be saved, so this try is the only one.
			}
		changed();
		const revoked = (async () => {
			// A file that couldn't be opened stays, to be revoked at a later start.
			const confirmed = session ? await revoke(session) : !discard;
			if (confirmed) {
				discard?.();
				parked();
			}
			return confirmed;
		})();
		return { removed, revoked };
	}

	// What a quit or a lost connection left to be revoked.
	for (const { secrets, discard } of store.leftovers())
		if (secrets)
			void revoke(secrets).then((confirmed) => {
				if (confirmed) discard();
			});

	async function renew(session: Secrets, half: Half) {
		const held = session[half];
		const next =
			half === "openai"
				? await openai.refresh(session.clientId, held.refreshToken)
				: await server?.refresh(held.refreshToken);
		if (current !== session) {
			if (next)
				await drop({ ...session, openai: null, server: null, [half]: next });
			throw new SignedOut();
		}
		if (!next) {
			end();
			throw new SignedOut();
		}
		// A renewed ID token is dropped here: it has no nonce, so on its own it
		// would sign anyone in.
		const { accessToken, refreshToken, expiresAt } = next;
		session[half] = { accessToken, refreshToken, expiresAt };
		keep(session);
		return accessToken;
	}

	/** A token to use now. `rejected` is one that just got a 401. */
	async function token(session: Secrets, half: Half, rejected?: string) {
		// Never write an ended sign-in back to disk.
		if (current !== session) throw new SignedOut();
		if (unsaved) keep(session);
		const held = session[half];
		if (held.accessToken !== rejected && held.expiresAt - Date.now() > 60_000)
			return held.accessToken;
		let renewal = renewals.get(held);
		if (!renewal) {
			renewal = renew(session, half);
			renewals.set(held, renewal);
			renewal.catch(() => renewals.delete(held));
		}
		return renewal;
	}

	async function signIn(): Promise<State> {
		if (!server) throw new UserError("This build has no server configured.");
		if (current) throw new UserError("You're already signed in.");
		store.check();
		attempt?.abort();
		attempt = new AbortController();
		const { signal } = attempt;
		const known = store.registration();
		const hostId = known.hostId ?? `urn:uuid:${randomUUID()}`;
		store.register({ ...known, hostId });

		const grant = await authorize(provider, {
			hostId,
			clientId: known.clientId ?? null,
			onRegistered: (clientId) =>
				store.register({ ...store.registration(), clientId }),
			openBrowser: options.openBrowser,
			giveUp,
			signal,
		});
		let issued: Tokens | undefined;
		try {
			stillWanted(signal);
			if (known.subject && known.subject !== grant.subject)
				throw new UserError(
					"That's a different ChatGPT account than the one Scrubjay is linked to.",
				);
			// Only the ID token goes to Supabase, never an OpenAI token.
			const reply = await server.signIn(grant.idToken, grant.rawNonce);
			issued = reply.tokens;
			stillWanted(signal);
			if (!reply.tokens)
				throw refusal(reply, grant.clientId, grant.subject, !!known.subject);
			const { clientId, subject, email } = grant;
			const session = {
				clientId,
				email,
				openai: {
					accessToken: grant.accessToken,
					refreshToken: grant.refreshToken,
					expiresAt: grant.expiresAt,
				},
				server: reply.tokens,
			};
			store.register({ hostId, clientId, subject });
			// A file that couldn't be opened still has to be revoked, not replaced.
			store.retire();
			store.save(session);
			current = session;
		} catch (failure) {
			// Only what this attempt received: nothing else is touched.
			await drop({
				clientId: grant.clientId,
				email: grant.email,
				openai: {
					accessToken: grant.accessToken,
					refreshToken: grant.refreshToken,
					expiresAt: grant.expiresAt,
				},
				server: issued ?? null,
			});
			throw failure;
		}
		changed();
		return state();
	}

	function refusal(
		{ status, message }: { status: number; message: string },
		clientId: string,
		subject: string,
		linked: boolean,
	) {
		// The provider isn't set up, or for another client id.
		if (/unacceptable audience|custom provider .* not found/i.test(message))
			return new UserError(
				`Your server doesn't know this app yet. Register client id ${clientId} and subject ${subject}, then sign in again.`,
			);
		if (status !== 403)
			return new UserError("Your server refused the sign-in.");
		// Let the next try choose another account.
		if (!linked) {
			const { hostId } = store.registration();
			store.register(hostId ? { hostId } : {});
		}
		return new UserError(
			`This account isn't allowed on your server (subject ${subject}).`,
		);
	}

	/** Asks this project's server, as the signed-in person. */
	async function request(toUrl: (project: string) => URL, init: RequestInit) {
		const session = current;
		if (!session || !config) throw new SignedOut();
		const url = toUrl(config.url);
		const stillCurrent = () => {
			if (current !== session) throw new SignedOut();
		};
		async function ask(accessToken: string) {
			const headers = new Headers(init.headers);
			headers.set("apikey", config?.key ?? "");
			headers.set("authorization", `Bearer ${accessToken}`);
			const limit = AbortSignal.timeout(30_000);
			const response = await fetch(url, {
				...init,
				headers,
				redirect: "error",
				signal: init.signal ? AbortSignal.any([init.signal, limit]) : limit,
			});
			// Read it all now, so nothing arrives after the check.
			const body = await response.arrayBuffer();
			stillCurrent();
			return new Response(body.byteLength ? body : null, response);
		}

		let used = await token(session, "server");
		const response = await ask(used);
		if (response.status !== 401) return response;
		used = await token(session, "server", used);
		const again = await ask(used);
		if (again.status === 401) throw new SignedOut();
		return again;
	}

	/** Asks the database. `path` can come from anywhere, so it is checked. */
	const send = (path: string, init: RequestInit = {}) =>
		request((project) => databaseUrl(project, path), init);

	/** The auth server's own lists and questions, for connecting AIs. */
	const auth = (
		path:
			| "health"
			| `oauth/authorizations/${string}`
			| `user/oauth/grants${string}`,
		init: RequestInit = {},
	) => request((project) => new URL(`/auth/v1/${path}`, project), init);

	return {
		state,
		/** The sign-in in use, only to tell it apart from a later one. */
		session: (): object | null => current,
		signIn,
		cancel() {
			attempt?.abort();
		},
		send,
		auth,
		/**
		 * `revoked` is false if OpenAI or the server never confirmed it.
		 * `removed` is false if the sign-in is still saved on this Mac.
		 */
		async signOut() {
			attempt?.abort();
			const { removed, revoked } = end();
			return { removed, revoked: await revoked };
		},
		/**
		 * A current OpenAI access token, for main's own requests. Pass the one
		 * OpenAI just answered 401 to, to have it renewed.
		 */
		async accessToken(rejected?: string) {
			if (!current) throw new SignedOut();
			return token(current, "openai", rejected);
		},
	};
}
