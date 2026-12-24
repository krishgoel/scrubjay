// Sign in with ChatGPT: authorization code with PKCE, in the system browser.
// https://developers.openai.com/siwc/token-sharing-open-source/sign-in.md
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import { UserError } from "../bridge.ts";

export type Provider = {
	issuer: string;
	authorize: string;
	token: string;
	revoke: string;
	jwks: string;
};

export const OPENAI: Provider = {
	issuer: "https://auth.openai.com",
	authorize: "https://auth.openai.com/api/accounts/authorize",
	token: "https://auth.openai.com/api/accounts/oauth/token",
	revoke: "https://auth.openai.com/api/accounts/oauth/revoke",
	jwks: "https://auth.openai.com/.well-known/jwks.json",
};

const PLAN = ["offline_access", "resource.invoke", "chatgpt.tokens.use.direct"];
const SCOPE = ["openid", "profile", "email", ...PLAN].join(" ");
const RESOURCE = "https://api.openai.com/v1";
const ISSUED_ID = /^oaiapp_[A-Za-z0-9_-]{1,200}$/;
/** Refresh errors after which only a new sign-in helps. */
const UNUSABLE = new Set([
	"invalid_grant",
	"invalid_refresh_token",
	"token_expired",
	"refresh_token_expired",
	"refresh_token_invalidated",
	"refresh_token_reused",
]);

const tokenResponse = z.object({
	access_token: z.string().min(1),
	refresh_token: z.string().min(1),
	id_token: z.string().optional(),
	expires_in: z.number().positive(),
	scope: z.string().optional(),
});

const random = () => randomBytes(32).toString("base64url");
const sha256 = (value: string) => createHash("sha256").update(value);

/**
 * `giveUp` takes a grant that was issued and won't be used; the caller can write
 * it down before revoking.
 */
export function createOpenAI(
	provider: Provider,
	giveUp?: (clientId: string, refreshToken: string) => Promise<unknown>,
) {
	const keys = createRemoteJWKSet(new URL(provider.jwks));

	const post = (url: string, fields: Record<string, string>) =>
		fetch(url, {
			method: "POST",
			body: new URLSearchParams(fields),
			redirect: "error",
			signal: AbortSignal.timeout(30_000),
		});

	async function token(fields: Record<string, string>) {
		const response = await post(provider.token, {
			...fields,
			resource: RESOURCE,
		});
		const body: unknown = await response.json().catch(() => null);
		if (response.ok) {
			const tokens = tokenResponse.safeParse(body);
			if (tokens.success) return { tokens: tokens.data };
			// Issued but unusable: don't leave it alive.
			const left = z.object({ refresh_token: z.string() }).safeParse(body);
			if (left.success && fields.client_id)
				await abandon(fields.client_id, left.data.refresh_token);
			throw new UserError("OpenAI's answer wasn't understood. Try again.");
		}
		const code = z.string();
		const error = z
			.union([
				z.object({ error: code }).transform((b) => b.error),
				z.object({ error: z.object({ code }) }).transform((b) => b.error.code),
				z.object({ code }).transform((b) => b.code),
			])
			.safeParse(body);
		return { error: error.success ? error.data : "unknown" };
	}

	/** False if OpenAI never confirmed it. */
	async function revoke(clientId: string, refreshToken: string) {
		for (const wait of [0, 500, 1500]) {
			await new Promise((done) => setTimeout(done, wait));
			const response = await post(provider.revoke, {
				token: refreshToken,
				token_type_hint: "refresh_token",
				client_id: clientId,
			}).catch(() => null);
			if (response?.ok) return true;
			if (response && response.status < 500) break;
		}
		return false;
	}

	const abandon = giveUp ?? revoke;

	/** `nonce` is the hash sent to authorize. */
	async function verify(idToken: string, clientId: string, nonce: string) {
		try {
			const { payload } = await jwtVerify(idToken, keys, {
				issuer: provider.issuer,
				audience: clientId,
				algorithms: ["RS256"],
				requiredClaims: ["exp", "sub"],
				clockTolerance: 60,
			});
			if (Array.isArray(payload.aud) && payload.aud.length > 1)
				throw new Error("audience");
			if (payload.nonce !== nonce) throw new Error("nonce");
			return z
				.object({
					sub: z.string().min(1),
					email: z.string().min(1),
					email_verified: z.literal(true),
				})
				.parse(payload);
		} catch {
			throw new UserError("Your ChatGPT identity couldn't be verified.");
		}
	}

	return {
		verify,
		async exchange(fields: {
			client_id: string;
			code: string;
			code_verifier: string;
			redirect_uri: string;
		}) {
			const reply = await token({
				grant_type: "authorization_code",
				...fields,
			});
			if (!reply.tokens)
				throw new UserError("OpenAI didn't accept the sign-in. Try again.");
			return reply.tokens;
		},
		/** New tokens, or null when the old ones can never work again. */
		async refresh(clientId: string, refreshToken: string) {
			const reply = await token({
				grant_type: "refresh_token",
				client_id: clientId,
				refresh_token: refreshToken,
			});
			if (reply.error && UNUSABLE.has(reply.error)) return null;
			if (!reply.tokens)
				throw new UserError("Couldn't reach OpenAI. Try again.");
			const { access_token, refresh_token, expires_in } = reply.tokens;
			return {
				accessToken: access_token,
				refreshToken: refresh_token,
				expiresAt: Date.now() + expires_in * 1000,
			};
		},
		revoke,
		abandon,
	};
}

const cancelledError = () => new UserError("Sign-in was cancelled.");

/** For after every wait in a sign-in: a cancelled one goes no further. */
export function stillWanted(signal: AbortSignal) {
	if (signal.aborted) throw cancelledError();
}

/** Listens on a free loopback port for the one callback carrying `state`. */
async function listen(
	state: string,
	issuer: string,
	wanted: AbortSignal,
	limit = 600_000,
) {
	// A tab left open must not keep the port open.
	const signal = AbortSignal.any([wanted, AbortSignal.timeout(limit)]);
	let settle: (result: URLSearchParams | Error) => void = () => {};
	const callback = new Promise<URLSearchParams>((resolve, reject) => {
		settle = (result) =>
			result instanceof Error ? reject(result) : resolve(result);
	});
	// Nobody may be waiting yet when a cancel arrives.
	callback.catch(() => {});

	let host = "";
	const server = createServer((request, response) => {
		// Null for a request target that isn't a URL; throwing here would reach main.
		const url = URL.parse(request.url ?? "/", `http://${host}`);
		const reply = (status: number, text: string) =>
			response
				.writeHead(status, {
					"content-type": "text/plain; charset=utf-8",
					connection: "close",
				})
				.end(text);
		// The Host check stops a web page that resolves its own name to us.
		if (
			request.method !== "GET" ||
			request.headers.host !== host ||
			url?.pathname !== "/auth/callback"
		)
			reply(404, "Not found");
		else if (url.searchParams.get("state") !== state)
			reply(400, "This isn't the sign-in Scrubjay is waiting for.");
		else answer(url.searchParams, reply);
	});

	function answer(
		params: URLSearchParams,
		reply: (status: number, text: string) => void,
	) {
		reply(200, "You can close this tab and go back to Scrubjay.");
		// One callback with the right state is all it takes.
		server.close();
		const from = params.get("iss");
		if (from && from !== issuer)
			settle(new UserError("That sign-in came from somewhere else."));
		else if (params.has("error"))
			settle(
				new UserError(
					params.get("error") === "access_denied"
						? "You didn't allow access, so nothing changed."
						: "OpenAI couldn't sign you in. Try again.",
				),
			);
		else settle(params);
	}
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
	const cancelled = () => settle(cancelledError());
	signal.addEventListener("abort", cancelled);
	return {
		redirectUri: `http://${host}/auth/callback`,
		callback,
		close() {
			signal.removeEventListener("abort", cancelled);
			server.close();
		},
	};
}

/** One sign-in, from opening the browser to a verified identity. */
export async function authorize(
	provider: Provider,
	options: {
		hostId: string;
		/** The id issued to this install before, if any. */
		clientId: string | null;
		/** Called once the id is known, before anything can fail. */
		onRegistered?: (clientId: string) => void;
		openBrowser: (url: string) => Promise<void>;
		signal: AbortSignal;
		/** See `createOpenAI`. */
		giveUp?: (clientId: string, refreshToken: string) => Promise<unknown>;
		/** How long to wait for the browser, in ms. */
		limit?: number;
	},
) {
	const openai = createOpenAI(provider, options.giveUp);
	const state = random();
	const verifier = random();
	const rawNonce = random();
	const nonce = sha256(rawNonce).digest("hex");
	const listener = await listen(
		state,
		provider.issuer,
		options.signal,
		options.limit,
	);
	try {
		const url = new URL(provider.authorize);
		url.search = new URLSearchParams({
			client_id: options.clientId ?? "dynamic_agent_client",
			...(options.clientId ? {} : { agent_name_hint: "Scrubjay" }),
			ext_agent_host_id: options.hostId,
			response_type: "code",
			redirect_uri: listener.redirectUri,
			scope: SCOPE,
			resource: RESOURCE,
			state,
			nonce,
			code_challenge_method: "S256",
			code_challenge: sha256(verifier).digest("base64url"),
		}).toString();
		stillWanted(options.signal);
		await options.openBrowser(url.href);
		const params = await listener.callback;
		stillWanted(options.signal);

		const named = params.get("client_id");
		if (options.clientId && named && named !== options.clientId)
			throw new UserError("OpenAI answered for a different app registration.");
		const clientId = options.clientId ?? named ?? "";
		if (!ISSUED_ID.test(clientId))
			throw new UserError("OpenAI didn't finish registering Scrubjay.");
		options.onRegistered?.(clientId);

		const tokens = await openai.exchange({
			client_id: clientId,
			code: params.get("code") ?? "",
			code_verifier: verifier,
			redirect_uri: listener.redirectUri,
		});
		// From here OpenAI has issued tokens, so giving up means revoking them.
		try {
			const idToken = tokens.id_token ?? "";
			const identity = await openai.verify(idToken, clientId, nonce);
			const granted = (tokens.scope ?? "").split(" ");
			if (!PLAN.every((scope) => granted.includes(scope)))
				throw new UserError(
					"Scrubjay needs to use your ChatGPT plan. Sign in again and allow it.",
				);
			stillWanted(options.signal);
			return {
				clientId,
				subject: identity.sub,
				email: identity.email,
				idToken,
				rawNonce,
				accessToken: tokens.access_token,
				refreshToken: tokens.refresh_token,
				expiresAt: Date.now() + tokens.expires_in * 1000,
			};
		} catch (error) {
			await openai.abandon(clientId, tokens.refresh_token);
			throw error;
		}
	} finally {
		listener.close();
	}
}
