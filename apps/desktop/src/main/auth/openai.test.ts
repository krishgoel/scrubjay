import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { connect } from "node:net";
import { authorize, createOpenAI } from "./openai.ts";
import { CLIENT_ID, standInOpenAI } from "./stand-in.ts";

let openai: Awaited<ReturnType<typeof standInOpenAI>>;
beforeAll(async () => {
	openai = await standInOpenAI();
});
afterAll(() => openai.stop());
beforeEach(() => {
	Object.assign(openai.state, {
		claims: {},
		foreignKey: false,
		exchangeDelay: 0,
		tokenRequests: [],
		revoked: [],
	});
});

/** Runs one sign-in, with `browser` standing in for the user's. */
function signIn(
	browser: (url: string) => unknown,
	options: { clientId?: string; signal?: AbortSignal } = {},
) {
	return authorize(openai.provider, {
		hostId: "urn:uuid:00000000-0000-4000-8000-000000000000",
		clientId: options.clientId ?? null,
		idTokenHint: null,
		signal: options.signal ?? new AbortController().signal,
		openBrowser: async (url) => {
			void browser(url);
		},
	});
}
const approve = (url: string) => fetch(openai.approve(url));

test("a first sign-in registers, proves the key and verifies the identity", async () => {
	let asked = new URL("http://unset");
	const grant = await signIn((url) => {
		asked = new URL(url);
		return approve(url);
	});
	const params = Object.fromEntries(asked.searchParams);
	expect(params).toMatchObject({
		client_id: "dynamic_agent_client",
		agent_name_hint: "Scrubjay",
		ext_agent_host_id: "urn:uuid:00000000-0000-4000-8000-000000000000",
		response_type: "code",
		scope:
			"openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
		resource: "https://api.openai.com/v1",
		code_challenge_method: "S256",
	});
	expect(params.redirect_uri).toMatch(
		/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/,
	);
	// The provider sees only the hash; the raw nonce goes to Supabase.
	expect(params.nonce).toBe(
		createHash("sha256").update(grant.rawNonce).digest("hex"),
	);
	expect(grant).toMatchObject({
		clientId: CLIENT_ID,
		subject: "subject-owner",
		email: "owner@example.com",
	});
});

test("a returning sign-in reuses the client id and refuses another one", async () => {
	let asked = new URL("http://unset");
	await signIn(
		(url) => {
			asked = new URL(url);
			return fetch(openai.approve(url));
		},
		{ clientId: CLIENT_ID },
	);
	expect(asked.searchParams.get("client_id")).toBe(CLIENT_ID);
	expect(asked.searchParams.has("agent_name_hint")).toBe(false);
	openai.state.tokenRequests = [];
	await expect(
		signIn(approve, { clientId: "oaiapp_someoneelse" }),
	).rejects.toThrow("different app registration");
	expect(openai.state.tokenRequests).toHaveLength(0);
});

test("a first sign-in needs an issued client id", async () => {
	for (const client_id of ["", "dynamic_agent_client", "other"])
		await expect(
			signIn((url) => fetch(openai.approve(url, { client_id }))),
		).rejects.toThrow("didn't finish registering");
});

test("forged callbacks are ignored until the real one arrives", async () => {
	const replies: number[] = [];
	const grant = await signIn(async (url) => {
		const good = openai.approve(url);
		const forged = [new URL(good), new URL(good), new URL(good)] as const;
		forged[0].searchParams.set("state", "wrong");
		forged[1].pathname = "/callback";
		forged[2].searchParams.delete("state");
		for (const target of forged) replies.push((await fetch(target)).status);
		// A web page reaching the port by another name.
		replies.push(
			(await fetch(good, { headers: { host: "evil.example" } })).status,
		);
		await fetch(good);
	});
	expect(replies).toEqual([400, 404, 400, 404]);
	expect(grant.subject).toBe("subject-owner");
	expect(openai.state.tokenRequests).toHaveLength(1);
});

test("an ID token that isn't ours is refused", async () => {
	const past = Math.floor(Date.now() / 1000) - 60;
	for (const claims of [
		{ nonce: "0".repeat(64) },
		{ aud: "oaiapp_someoneelse" },
		{ aud: [CLIENT_ID, "oaiapp_someoneelse"] },
		{ iss: "https://evil.example" },
		{ exp: past },
		{ exp: undefined },
		{ email_verified: false },
		{ sub: undefined },
	]) {
		openai.state.claims = claims;
		await expect(signIn(approve)).rejects.toThrow("couldn't be verified");
		// The tokens that came with it are no use to anyone.
		expect(openai.state.revoked.at(-1)).toBe(`refresh-${openai.state.issued}`);
	}
	openai.state.claims = {};
	openai.state.foreignKey = true;
	await expect(signIn(approve)).rejects.toThrow("couldn't be verified");
});

test("a code works once", async () => {
	await signIn(approve);
	const { grant_type, resource, ...used } = Object.fromEntries(
		openai.state.tokenRequests[0] ?? [],
	);
	await expect(
		createOpenAI(openai.provider).exchange(
			used as Parameters<ReturnType<typeof createOpenAI>["exchange"]>[0],
		),
	).rejects.toThrow("didn't accept the sign-in");
});

/** Sends bytes no HTTP client would, and returns what comes back. */
function raw(port: number, path: string) {
	return new Promise<string>((resolve, reject) => {
		let reply = "";
		const socket = connect(port, "127.0.0.1", () =>
			socket.write(
				`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`,
			),
		);
		socket.setTimeout(1000, () => socket.destroy(new Error("no reply")));
		socket.on("data", (data) => {
			reply += data;
		});
		socket.on("close", () => resolve(reply));
		socket.on("error", reject);
	});
}

test("a malformed request is refused and the sign-in goes on", async () => {
	const replies: string[] = [];
	const grant = await signIn(async (url) => {
		const good = openai.approve(url);
		for (const path of ["//[", "http://[", "*"])
			replies.push(await raw(Number(good.port), path));
		await fetch(good);
	});
	for (const reply of replies) expect(reply).toStartWith("HTTP/1.1 4");
	expect(grant.subject).toBe("subject-owner");
});

test("the listener closes after its one callback", async () => {
	openai.state.exchangeDelay = 200;
	let second: unknown;
	await signIn(async (url) => {
		const back = openai.approve(url);
		await fetch(back);
		second = await fetch(back).catch(() => "closed");
	});
	expect(second).toBe("closed");
});

test("a cancel during the exchange wins, and revokes what was issued", async () => {
	openai.state.exchangeDelay = 100;
	const cancel = new AbortController();
	await expect(
		signIn(
			async (url) => {
				await approve(url);
				await Bun.sleep(30);
				cancel.abort();
			},
			{ signal: cancel.signal },
		),
	).rejects.toThrow("cancelled");
	expect(openai.state.revoked).toEqual([`refresh-${openai.state.issued}`]);
});

test("a refused, foreign-issuer or cancelled sign-in exchanges nothing", async () => {
	await expect(
		signIn((url) => fetch(openai.approve(url, { error: "access_denied" }))),
	).rejects.toThrow("didn't allow");
	await expect(
		signIn((url) =>
			fetch(openai.approve(url, { iss: "https://evil.example" })),
		),
	).rejects.toThrow("somewhere else");
	const cancel = new AbortController();
	await expect(
		signIn(() => cancel.abort(), { signal: cancel.signal }),
	).rejects.toThrow("cancelled");
	expect(openai.state.tokenRequests).toHaveLength(0);
});

test("missing ChatGPT plan permission stops the sign-in", async () => {
	openai.state.scope = "openid profile email offline_access";
	await expect(signIn(approve)).rejects.toThrow("ChatGPT plan");
	expect(openai.state.revoked).toEqual([`refresh-${openai.state.issued}`]);
	openai.state.scope =
		"openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
});

test("a refresh rotates tokens and says when they are unusable", async () => {
	const client = createOpenAI(openai.provider);
	const next = await client.refresh(CLIENT_ID, "refresh-old");
	expect(next?.refreshToken).toMatch(/^refresh-\d+$/);
	expect(openai.state.tokenRequests[0]?.get("resource")).toBe(
		"https://api.openai.com/v1",
	);
	openai.state.refreshError = "refresh_token_reused";
	expect(await client.refresh(CLIENT_ID, "refresh-old")).toBeNull();
	openai.state.refreshError = "server_error";
	await expect(client.refresh(CLIENT_ID, "refresh-old")).rejects.toThrow();
	openai.state.refreshError = null;
});
