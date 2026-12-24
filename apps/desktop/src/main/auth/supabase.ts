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
/** The auth server words a refusal in one of two ways. */
const failure = z.union([
	z.object({ msg: z.string() }).transform((body) => body.msg),
	z
		.object({ error_description: z.string() })
		.transform((body) => body.error_description),
]);
/** Only the auth server names an error. A gateway refusing the key does not. */
const coded = z.object({ error_code: z.string() });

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

	/** New tokens, or null when this session is over. */
	async function refresh(refreshToken: string) {
		const response = await post("token?grant_type=refresh_token", {
			refresh_token: refreshToken,
		});
		const body: unknown = await response.json().catch(() => null);
		if (response.ok) return toTokens(body);
		// Anything but the server's own refusal counts as not reaching it.
		if ([400, 401, 403].includes(response.status))
			if (coded.safeParse(body).success) return null;
		throw new UserError("Couldn't reach your server. Try again.");
	}
	/** Ends this session on the server, and no other. */
	const logout = (accessToken: string) =>
		post("logout?scope=local", {}, accessToken);

	return {
		/** A session for this ID token and its raw nonce, or why not. */
		async signIn(idToken: string, nonce: string) {
			const response = await post("token?grant_type=id_token", {
				provider: "custom:openai",
				id_token: idToken,
				nonce,
			});
			const body: unknown = await response.json().catch(() => null);
			if (!response.ok) {
				const said = failure.safeParse(body);
				return {
					status: response.status,
					message: said.success ? said.data : "",
				};
			}
			if (session.safeParse(body).success) return { tokens: toTokens(body) };
			// A session was opened that can't be used, so close it.
			const opened = session.pick({ access_token: true }).safeParse(body);
			if (opened.success)
				await logout(opened.data.access_token).catch(() => {});
			throw new UserError("Your server's answer wasn't understood. Try again.");
		},
		refresh,
		/** For signing out: false if the server never confirmed it. */
		async end(held: { accessToken: string; refreshToken: string }) {
			try {
				const first = await logout(held.accessToken);
				if (first.ok) return true;
				if (![401, 403].includes(first.status)) return false;
				// The access token ran out: renew once to have one to sign out with.
				const next = await refresh(held.refreshToken);
				return !next || (await logout(next.accessToken)).ok;
			} catch {
				return false;
			}
		},
	};
}
export type ServerAuth = ReturnType<typeof createServerAuth>;
