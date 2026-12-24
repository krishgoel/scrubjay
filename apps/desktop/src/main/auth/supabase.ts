// The three calls to Supabase's auth server. No client library: its background
// renewal would be a second owner of the session.
import { z } from "zod";
import { UserError } from "../bridge.ts";

export type Config = { url: string; key: string };

const session = z.object({
	access_token: z.string().min(1),
	refresh_token: z.string().min(1),
	expires_in: z.number().positive(),
});
const failure = z.object({ msg: z.string() });

const toTokens = (body: unknown) => {
	const { access_token, refresh_token, expires_in } = session.parse(body);
	return {
		accessToken: access_token,
		refreshToken: refresh_token,
		expiresAt: Date.now() + expires_in * 1000,
	};
};

export function createServerAuth({ url, key }: Config) {
	const post = (path: string, fields: object, accessToken?: string) =>
		fetch(`${url}/auth/v1/${path}`, {
			method: "POST",
			headers: {
				apikey: key,
				"content-type": "application/json",
				...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
			},
			body: JSON.stringify(fields),
			redirect: "error",
			signal: AbortSignal.timeout(30_000),
		});

	return {
		/** A session for this ID token and its raw nonce, or why not. */
		async signIn(idToken: string, nonce: string) {
			const response = await post("token?grant_type=id_token", {
				provider: "custom:openai",
				id_token: idToken,
				nonce,
			});
			const body: unknown = await response.json().catch(() => null);
			if (response.ok) return { tokens: toTokens(body) };
			const said = failure.safeParse(body);
			return {
				status: response.status,
				message: said.success ? said.data.msg : "",
			};
		},
		/** New tokens, or null when this session is over. */
		async refresh(refreshToken: string) {
			const response = await post("token?grant_type=refresh_token", {
				refresh_token: refreshToken,
			});
			if ([400, 401, 403].includes(response.status)) return null;
			if (!response.ok)
				throw new UserError("Couldn't reach your server. Try again.");
			return toTokens(await response.json());
		},
		/** Ends this session on the server, and no other. */
		logout: (accessToken: string) =>
			post("logout?scope=local", {}, accessToken),
	};
}
export type ServerAuth = ReturnType<typeof createServerAuth>;
