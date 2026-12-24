import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	test,
} from "bun:test";
import { createHash } from "node:crypto";
import { chmod, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createAccount, readConfig } from "./account.ts";
import { CLIENT_ID, standInOpenAI } from "./stand-in.ts";
import { standInSupabase } from "./stand-in-supabase.ts";
import { type Cipher, createStore } from "./store.ts";

let openai: Awaited<ReturnType<typeof standInOpenAI>>;
let supabase: ReturnType<typeof standInSupabase>;
beforeAll(async () => {
	openai = await standInOpenAI();
	supabase = standInSupabase();
});
afterAll(() => {
	openai.stop();
	supabase.stop();
});
beforeEach(() => {
	Object.assign(openai.state, {
		claims: {},
		refreshError: null,
		refreshDelay: 0,
		expiresIn: 3600,
		jwksDelay: 0,
		tokenRequests: [],
		revoked: [],
	});
	Object.assign(supabase.state, { refusal: null, delay: 0, requests: [] });
});

/** Not real encryption; enough to see what is written in the clear. */
const cipher: Cipher = {
	isEncryptionAvailable: () => true,
	encryptString: (text) => Buffer.from(Buffer.from(text).map((b) => b ^ 0x5a)),
	decryptString: (data) => Buffer.from(data.map((b) => b ^ 0x5a)).toString(),
};

const accounts: ReturnType<typeof createAccount>[] = [];
afterEach(() => {
	for (const account of accounts.splice(0)) account.dispose();
});

async function setUp(options: { cipher?: Cipher; file?: string } = {}) {
	const file =
		options.file ??
		join(await mkdtemp(join(tmpdir(), "scrubjay-auth-")), "account");
	const browser: URL[] = [];
	const account = createAccount({
		provider: openai.provider,
		store: createStore(file, options.cipher ?? cipher),
		config: { url: supabase.url, key: "sb_publishable_test" },
		openBrowser: async (url) => {
			browser.push(new URL(url));
			void fetch(openai.approve(url));
		},
		onChange: () => {},
	});
	accounts.push(account);
	const saved = async () => cipher.decryptString(await readFile(file));
	return { account, browser, file, saved };
}

test("signing in stores everything encrypted and owner-only", async () => {
	const { account, browser, file, saved } = await setUp();
	await account.signIn();
	expect(account.state()).toEqual({
		signedIn: true,
		email: "owner@example.com",
	});
	expect((await stat(file)).mode & 0o777).toBe(0o600);
	const raw = (await readFile(file)).toString("latin1");
	for (const secret of ["access-", "refresh-", "eyJ", "owner@example.com"])
		expect(raw).not.toContain(secret);

	// Supabase gets the ID token and the raw nonce, and no OpenAI token.
	const sent = supabase.state.requests.map((r) => r.body).join();
	const { nonce, provider } = JSON.parse(
		supabase.state.requests[0]?.body ?? "",
	);
	expect(provider).toBe("custom:openai");
	expect(createHash("sha256").update(nonce).digest("hex")).toBe(
		browser[0]?.searchParams.get("nonce") ?? "",
	);
	expect(sent).not.toMatch(/access-\d|refresh-\d/);
	// With the ID token, a kept nonce could be replayed.
	expect(await saved()).not.toContain(nonce);
});

test("it won't sign in when the Mac can't encrypt", async () => {
	const { account, browser } = await setUp({
		cipher: { ...cipher, isEncryptionAvailable: () => false },
	});
	await expect(account.signIn()).rejects.toThrow("can't encrypt");
	expect(browser).toHaveLength(0);
});

test("a saved sign-in that can't be read is left alone", async () => {
	const { account, file } = await setUp();
	await account.signIn();
	await writeFile(file, "damaged");
	const next = await setUp({ file });
	expect(next.account.state().signedIn).toBe(false);
	await expect(next.account.signIn()).rejects.toThrow("can't read");
	expect((await readFile(file)).toString()).toBe("damaged");
});

test("signing in again reuses the registration and refuses another account", async () => {
	const { account, browser, saved } = await setUp();
	await account.signIn();
	const hostId = browser[0]?.searchParams.get("ext_agent_host_id");
	expect(hostId).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);
	await account.signIn();
	const again = browser[1]?.searchParams;
	expect(again?.get("client_id")).toBe(CLIENT_ID);
	expect(again?.get("ext_agent_host_id")).toBe(hostId ?? "");
	expect(again?.get("id_token_hint")).toMatch(/^eyJ/);

	openai.state.claims = { sub: "subject-stranger" };
	const before = await saved();
	supabase.state.requests = [];
	openai.state.revoked = [];
	await expect(account.signIn()).rejects.toThrow("different ChatGPT account");
	expect(supabase.state.requests).toHaveLength(0);
	expect(openai.state.revoked).toHaveLength(1);
	expect(await saved()).toBe(before);
});

test("a refusing server says what to register, and keeps no tokens", async () => {
	const { account, browser, saved } = await setUp();
	supabase.state.refusal = {
		status: 400,
		msg: "Unacceptable audience in id_token: [x]",
	};
	await expect(account.signIn()).rejects.toThrow(
		`client id ${CLIENT_ID} and subject subject-owner`,
	);
	expect(account.state().signedIn).toBe(false);
	expect(await saved()).not.toMatch(/access-\d|refresh-\d|eyJ/);
	expect(openai.state.revoked).toHaveLength(1);
	// The id must survive, or every attempt registers a new one.
	supabase.state.refusal = null;
	await account.signIn();
	expect(browser[1]?.searchParams.get("client_id")).toBe(CLIENT_ID);

	const other = await setUp();
	supabase.state.refusal = {
		status: 403,
		msg: "This account is not allowed here.",
	};
	await expect(other.account.signIn()).rejects.toThrow("subject-owner");
	supabase.state.refusal = null;
	// A wrong account must not stay stuck: the next try starts over.
	await other.account.signIn();
	expect(other.browser[1]?.searchParams.get("client_id")).toBe(
		"dynamic_agent_client",
	);
});

test("refreshes happen one at a time and replace everything together", async () => {
	const { account, saved } = await setUp();
	// Short enough that the next use has to refresh.
	openai.state.expiresIn = 30;
	await account.signIn();
	openai.state.expiresIn = 3600;
	openai.state.tokenRequests = [];
	openai.state.refreshDelay = 50;
	const [a, b] = await Promise.all([
		account.accessToken(),
		account.accessToken(),
	]);
	expect(a).toBe(b ?? "");
	expect(openai.state.tokenRequests).toHaveLength(1);
	const n = a?.split("-")[1];
	expect(await saved()).toContain(`"refreshToken":"refresh-${n}"`);
});

test("signing out revokes, forgets, and beats a refresh in flight", async () => {
	const { account, saved } = await setUp();
	openai.state.expiresIn = 30;
	await account.signIn();
	openai.state.refreshDelay = 100;
	const refreshing = account.accessToken();
	await Bun.sleep(20);
	expect(await account.signOut()).toEqual({ revoked: true, removed: true });
	expect(await refreshing).toBeNull();
	expect(account.state()).toEqual({ signedIn: false, email: null });
	expect(await saved()).not.toMatch(/access-\d|refresh-\d|eyJ|supabase-/);
	// The original session, and the one the late refresh produced.
	expect(openai.state.revoked).toHaveLength(2);
});

test("an unusable refresh token signs you out", async () => {
	const { account, saved } = await setUp();
	openai.state.expiresIn = 30;
	await account.signIn();
	openai.state.refreshError = "refresh_token_reused";
	expect(await account.accessToken()).toBeNull();
	expect(account.state().signedIn).toBe(false);
	expect(await saved()).not.toMatch(/"refreshToken"/);
});

const loggedOut = () =>
	supabase.state.requests.some((r) => r.path === "/auth/v1/logout");
const latest = () => `refresh-${openai.state.issued}`;
const session = async (account: ReturnType<typeof createAccount>) =>
	(await account.supabase?.auth.getSession())?.data.session;

test("signing out beats a refresh that is still being checked", async () => {
	const first = await setUp();
	openai.state.expiresIn = 30;
	await first.account.signIn();
	// A fresh start has no signing keys yet, so the check takes a while.
	const { account, saved } = await setUp({ file: first.file });
	openai.state.jwksDelay = 150;
	const refreshing = account.accessToken();
	await Bun.sleep(50);
	await account.signOut();
	expect(await refreshing).toBeNull();
	expect(await saved()).not.toMatch(/access-\d|refresh-\d/);
	expect(openai.state.revoked).toContain(latest());
});

test("an unusable refresh token ends the server session too", async () => {
	const { account, saved } = await setUp();
	openai.state.expiresIn = 30;
	await account.signIn();
	openai.state.refreshError = "invalid_grant";
	expect(await account.accessToken()).toBeNull();
	expect(loggedOut()).toBe(true);
	expect(await session(account)).toBeNull();
	expect(await saved()).not.toContain("supabase-");
});

test("a server session that ends takes the OpenAI one with it", async () => {
	const { account, saved } = await setUp();
	await account.signIn();
	// Supabase does this by itself when it can't renew a session.
	await account.supabase?.auth.signOut({ scope: "local" });
	await Bun.sleep(50);
	expect(await account.accessToken()).toBeNull();
	expect(await saved()).not.toMatch(/access-\d|refresh-\d/);
	expect(openai.state.revoked).toEqual([latest()]);
});

/** Fails to save anything `refused` matches, as a full disk would. */
function failing(refused: () => RegExp | null): Cipher {
	return {
		...cipher,
		encryptString(text) {
			if (refused()?.test(text)) throw new Error("disk full");
			return cipher.encryptString(text);
		},
	};
}

test("a sign-in that can't be saved leaves no access behind", async () => {
	const { account, saved } = await setUp({
		cipher: failing(() => /"tokens"/),
	});
	await expect(account.signIn()).rejects.toThrow("disk full");
	expect(openai.state.revoked).toEqual([latest()]);
	expect(loggedOut()).toBe(true);
	expect(await session(account)).toBeNull();
	expect(await saved()).not.toContain("supabase-");
});

test("rotated tokens that can't be saved are not thrown away", async () => {
	let refused: RegExp | null = null;
	const { account, saved } = await setUp({ cipher: failing(() => refused) });
	openai.state.expiresIn = 30;
	await account.signIn();
	openai.state.expiresIn = 3600;
	refused = /./;
	await expect(account.accessToken()).rejects.toThrow("disk full");
	// The old refresh token is spent, so the new one is all there is.
	expect(await account.accessToken()).toBe(`access-${openai.state.issued}`);
	// Once the disk takes writes again, the next use saves them for a restart.
	refused = null;
	await account.accessToken();
	expect(await saved()).toContain(`"refreshToken":"${latest()}"`);
});

test("signing out when the disk can't be written leaves no saved access", async () => {
	let refused: RegExp | null = null;
	const { account, file } = await setUp({ cipher: failing(() => refused) });
	await account.signIn();
	refused = /./;
	expect(await account.signOut()).toEqual({ revoked: true, removed: true });
	// What can't be rewritten is removed, so a restart finds nothing to use.
	const next = await setUp({ file });
	expect(next.account.state().signedIn).toBe(false);
	expect(await session(next.account)).toBeNull();
	await expect(readFile(file)).rejects.toThrow("ENOENT");
});

test("signing out says when the saved sign-in couldn't be removed", async () => {
	const { account, file } = await setUp();
	await account.signIn();
	// Nothing in the folder can be written or deleted.
	await chmod(dirname(file), 0o500);
	try {
		expect(await account.signOut()).toEqual({
			revoked: true,
			removed: false,
		});
		expect(account.state().signedIn).toBe(false);
	} finally {
		await chmod(dirname(file), 0o700);
	}
});

test("signing out never deletes a sign-in it couldn't read", async () => {
	const { account, file } = await setUp();
	await account.signIn();
	// A locked keychain looks like this, and may open next time.
	await writeFile(file, "locked");
	const next = await setUp({ file });
	expect(await next.account.signOut()).toEqual({
		revoked: true,
		removed: false,
	});
	expect((await readFile(file)).toString()).toBe("locked");
});

test("signing out during the server sign-in wins", async () => {
	const { account, saved } = await setUp();
	supabase.state.delay = 150;
	const signingIn = account.signIn();
	signingIn.catch(() => {});
	await Bun.sleep(75);
	await account.signOut();
	await expect(signingIn).rejects.toThrow("cancelled");
	expect(account.state().signedIn).toBe(false);
	expect(await session(account)).toBeNull();
	expect(await saved()).not.toMatch(/access-\d|refresh-\d|supabase-/);
	expect(openai.state.revoked).toContain(latest());
});

test("a replaced sign-in doesn't undo the one that replaced it", async () => {
	const { account } = await setUp();
	supabase.state.delay = 150;
	const first = account.signIn();
	first.catch(() => {});
	await Bun.sleep(75);
	await account.signIn();
	await expect(first).rejects.toThrow("cancelled");
	expect(account.state().signedIn).toBe(true);
	expect(await session(account)).not.toBeNull();
});

test("the server comes from the build, with a publishable key only", () => {
	const url = "https://example.supabase.co";
	expect(readConfig(url, "sb_publishable_x")).toEqual({
		url,
		key: "sb_publishable_x",
	});
	expect(
		readConfig("http://127.0.0.1:54321", "sb_publishable_x"),
	).not.toBeNull();
	for (const [u, k] of [
		[url, "sb_secret_x"],
		[url, "eyJhbGciOiJIUzI1NiJ9.e30.x"],
		["http://example.com", "sb_publishable_x"],
		["not a url", "sb_publishable_x"],
		[undefined, undefined],
	])
		expect(readConfig(u, k)).toBeNull();
});
