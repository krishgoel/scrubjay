// A local stand-in for OpenAI's sign-in, for tests. All identities are invented.
import { createHash } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import type { Provider } from "./openai.ts";

export const CLIENT_ID = "oaiapp_test0001";

type Claims = Record<string, unknown>;

export async function standInOpenAI() {
	const { privateKey, publicKey } = await generateKeyPair("RS256");
	const other = await generateKeyPair("RS256");
	const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };
	const codes = new Map<string, URL>();
	const state = {
		/** Overrides for the next ID tokens. */
		claims: {} as Claims,
		foreignKey: false,
		scope:
			"openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
		/** What a refresh answers instead of new tokens. */
		refreshError: null as string | object | null,
		refreshDelay: 0,
		/** Seconds the next access tokens last. */
		expiresIn: 3600,
		/** How long a code exchange takes. */
		exchangeDelay: 0,
		issued: 0,
		tokenRequests: [] as URLSearchParams[],
		revoked: [] as string[],
		revokeStatus: 200,
		/** Answer the token address with a redirect to one that would work. */
		redirect: false,
		/** A field the next token replies lack. */
		omit: null as string | null,
	};

	const server: ReturnType<typeof Bun.serve> = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request): Promise<Response> {
			const path = new URL(request.url).pathname;
			if (path === "/jwks") return Response.json({ keys: [jwk] });
			const body = new URLSearchParams(await request.text());
			if (path === "/revoke") {
				state.revoked.push(body.get("token") ?? "");
				return new Response(null, { status: state.revokeStatus });
			}
			if (path === "/token" && state.redirect)
				return new Response(null, {
					status: 307,
					headers: { location: "/moved" },
				});
			if (path !== "/token" && path !== "/moved")
				return new Response(null, { status: 404 });
			state.tokenRequests.push(body);
			const refused = (error: string | object) =>
				Response.json(typeof error === "string" ? { error } : error, {
					status: 400,
				});
			let nonce: string | undefined;
			if (body.get("grant_type") === "authorization_code") {
				const code = body.get("code") ?? "";
				const asked = codes.get(code);
				codes.delete(code);
				const challenge = createHash("sha256")
					.update(body.get("code_verifier") ?? "")
					.digest("base64url");
				if (
					!asked ||
					asked.searchParams.get("code_challenge") !== challenge ||
					asked.searchParams.get("redirect_uri") !== body.get("redirect_uri")
				)
					return refused("invalid_grant");
				nonce = asked.searchParams.get("nonce") ?? undefined;
				await Bun.sleep(state.exchangeDelay);
			} else {
				await Bun.sleep(state.refreshDelay);
				if (state.refreshError) return refused(state.refreshError);
			}
			const n = ++state.issued;
			const reply: Record<string, unknown> = {
				access_token: `access-${n}`,
				refresh_token: `refresh-${n}`,
				id_token: await idToken(nonce),
				token_type: "Bearer",
				expires_in: state.expiresIn,
				scope: state.scope,
			};
			if (state.omit) delete reply[state.omit];
			return Response.json(reply);
		},
	});
	const base = `http://127.0.0.1:${server.port}`;
	const provider: Provider = {
		issuer: base,
		authorize: `${base}/authorize`,
		token: `${base}/token`,
		revoke: `${base}/revoke`,
		jwks: `${base}/jwks`,
	};

	function idToken(nonce: string | undefined): Promise<string> {
		const now = Math.floor(Date.now() / 1000);
		return new SignJWT({
			iss: base,
			aud: CLIENT_ID,
			sub: "subject-owner",
			email: "owner@example.com",
			email_verified: true,
			nonce,
			iat: now,
			exp: now + 3600,
			...state.claims,
		})
			.setProtectedHeader({ alg: "RS256", kid: "k1" })
			.sign(state.foreignKey ? other.privateKey : privateKey);
	}

	return {
		provider,
		state,
		/** The user approving in the browser: where it is then sent. */
		approve(authorizeUrl: string, extra: Record<string, string> = {}) {
			const asked = new URL(authorizeUrl);
			const code = `code-${codes.size}-${crypto.randomUUID()}`;
			codes.set(code, asked);
			const back = new URL(asked.searchParams.get("redirect_uri") ?? "");
			back.search = new URLSearchParams({
				code,
				state: asked.searchParams.get("state") ?? "",
				client_id: CLIENT_ID,
				...extra,
			}).toString();
			return back;
		},
		stop: () => server.stop(true),
	};
}
