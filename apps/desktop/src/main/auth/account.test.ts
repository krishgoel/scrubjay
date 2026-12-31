import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	test,
} from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { chmod, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAccount, readConfig } from "./account.ts";
import { SignedOut } from "./signed-out.ts";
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
		exchangeDelay: 0,
		revokeStatus: 200,
		redirect: false,
		omit: null,
		tokenRequests: [],
		revoked: [],
	});
	supabase.reset();
});

/** Not real encryption; enough to see what is written in the clear. */
const cipher: Cipher = {
	isEncryptionAvailable: () => true,
	encryptString: (text) => Buffer.from(Buffer.from(text).map((b) => b ^ 0x5a)),
	decryptString: (data) => Buffer.from(data.map((b) => b ^ 0x5a)).toString(),
};
/** Fails to save while `full` says so, as a full disk would. */
const failing = (full: () => boolean): Cipher => ({
	...cipher,
	encryptString(text) {
		if (full()) throw new Error("disk full");
		return cipher.encryptString(text);
	},
});

const accounts: ReturnType<typeof createAccount>[] = [];
afterEach(() => {
	for (const account of accounts.splice(0)) account.cancel();
});

async function setUp(
	options: {
		cipher?: Cipher;
		folder?: string;
		onChange?: () => void;
		server?: string;
		/** A build that asks the owner for the project. */
		entered?: boolean;
	} = {},
) {
	const folder =
		options.folder ?? (await mkdtemp(join(tmpdir(), "scrubjay-auth-")));
	const browser: URL[] = [];
	const store = createStore(folder, options.cipher ?? cipher);
	const account = createAccount({
		provider: openai.provider,
		store,
		config: () => ({
			url: options.server ?? supabase.url,
			key: "sb_publishable_test",
		}),
		builtIn: !options.entered,
		openBrowser: async (url) => {
			browser.push(new URL(url));
			void fetch(openai.approve(url));
		},
		onChange: options.onChange ?? (() => {}),
	});
	accounts.push(account);
	/** The saved secrets in the clear, or "" when there are none. */
	const saved = () =>
		readFile(join(folder, "account")).then(
			(data) => cipher.decryptString(data),
			() => "",
		);
	return { account, browser, folder, store, saved };
}

const requests = (part: string) =>
	supabase.state.requests.filter((r) => r.path.includes(part));
/** Waits for a step to have been reached, however busy the machine. */
async function until(reached: () => unknown) {
	while (!reached()) await Bun.sleep(2);
}
const latest = () => `refresh-${openai.state.issued}`;
const out = { signedIn: false, email: null };
const ask = async (account: ReturnType<typeof createAccount>) =>
	(await (await account.send("/rest/v1/rpc/search")).json()) as {
		token: string;
		body: string;
	};

test("sign-in sends the server the ID token and nonce, and saves neither", async () => {
	const { account, browser, saved } = await setUp();
	await account.signIn();
	expect(account.state()).toEqual({
		signedIn: true,
		email: "owner@example.com",
	});
	const [sent] = requests("grant_type=id_token");
	const { nonce, provider } = JSON.parse(sent?.body ?? "");
	expect(provider).toBe("custom:openai");
	expect(createHash("sha256").update(nonce).digest("hex")).toBe(
		browser[0]?.searchParams.get("nonce") ?? "",
	);
	expect(sent?.body).not.toMatch(/access-\d|refresh-\d/);
	// An ID token starts "eyJ".
	expect(await saved()).not.toContain("eyJ");
	expect(await saved()).not.toContain(nonce);
});

test("it won't sign in when the Mac can't encrypt", async () => {
	const { account, browser } = await setUp({
		cipher: { ...cipher, isEncryptionAvailable: () => false },
	});
	await expect(account.signIn()).rejects.toThrow("can't encrypt");
	expect(browser).toHaveLength(0);
});

test("signing in while signed in is refused and touches nothing", async () => {
	const { account, browser, saved } = await setUp();
	await account.signIn();
	const before = await saved();
	await expect(account.signIn()).rejects.toThrow("already signed in");
	expect(browser).toHaveLength(1);
	expect(await saved()).toBe(before);
	expect(openai.state.revoked).toEqual([]);
});

test("a restart keeps the sign-in, and a damaged file asks for a new one", async () => {
	const { account, folder } = await setUp();
	await account.signIn();
	expect((await setUp({ folder })).account.state().signedIn).toBe(true);
	await Bun.write(join(folder, "account"), "damaged");
	const next = await setUp({ folder });
	expect(next.account.state()).toEqual(out);
	await next.account.signIn();
	// The same registration, not a new app.
	expect(next.browser[0]?.searchParams.get("client_id")).toBe(CLIENT_ID);
});

test("a refusing server says what to register and keeps nothing", async () => {
	const { account, browser, saved } = await setUp();
	// The auth server's own answers: no provider yet, then another client id.
	for (const said of [
		{ msg: 'Custom provider "custom:openai" not found' },
		{ error_description: "Unacceptable audience in id_token: [x]" },
	]) {
		supabase.state.refusal = { status: 400, ...said };
		await expect(account.signIn()).rejects.toThrow(
			`client id ${CLIENT_ID} and subject subject-owner`,
		);
		expect(await saved()).toBe("");
		expect(openai.state.revoked.at(-1)).toBe(latest());
	}
	// The id must survive, or every attempt registers a new one.
	supabase.state.refusal = null;
	await account.signIn();
	expect(browser[1]?.searchParams.get("client_id")).toBe(CLIENT_ID);

	const other = await setUp();
	supabase.state.refusal = { status: 403, msg: "Not allowed here." };
	await expect(other.account.signIn()).rejects.toThrow("subject-owner");
	supabase.state.refusal = null;
	// A wrong account must not stay stuck: the next try starts over.
	await other.account.signIn();
	expect(other.browser[1]?.searchParams.get("client_id")).toBe(
		"dynamic_agent_client",
	);
});

test("another account than the linked one is refused before the server", async () => {
	const { account, store } = await setUp();
	store.register({ clientId: CLIENT_ID, subject: "subject-owner" });
	openai.state.claims = { sub: "subject-stranger" };
	await expect(account.signIn()).rejects.toThrow("different ChatGPT account");
	expect(supabase.state.requests).toHaveLength(0);
	expect(openai.state.revoked).toEqual([latest()]);
});

test("cancelling at the server step gives up what that attempt received", async () => {
	const { account, saved } = await setUp();
	supabase.state.delay = 100;
	const signingIn = account.signIn();
	signingIn.catch(() => {});
	await until(() => requests("grant_type=id_token").length);
	account.cancel();
	await expect(signingIn).rejects.toThrow("cancelled");
	expect(account.state()).toEqual(out);
	expect(await saved()).toBe("");
	expect(openai.state.revoked).toEqual([latest()]);
	expect(requests("logout")).toHaveLength(1);
});

test("a second attempt replaces the first, which cleans up only its own", async () => {
	const { account } = await setUp();
	supabase.state.delay = 150;
	const first = account.signIn();
	first.catch(() => {});
	await until(() => requests("grant_type=id_token").length);
	await account.signIn();
	await expect(first).rejects.toThrow("cancelled");
	expect(account.state().signedIn).toBe(true);
	expect(openai.state.revoked).toHaveLength(1);
	expect(requests("logout")).toHaveLength(1);
});

test("a sign-in that can't be saved leaves no access behind", async () => {
	const { account } = await setUp({ cipher: failing(() => true) });
	await expect(account.signIn()).rejects.toThrow("disk full");
	expect(account.state()).toEqual(out);
	expect(openai.state.revoked).toEqual([latest()]);
	expect(requests("logout")).toHaveLength(1);
});

test("renewals happen once, rotate, and store no ID token", async () => {
	const { account, saved } = await setUp();
	// Short enough that the next use has to renew.
	openai.state.expiresIn = 30;
	await account.signIn();
	openai.state.expiresIn = 3600;
	openai.state.tokenRequests = [];
	openai.state.refreshDelay = 50;
	const [a, b] = await Promise.all([
		account.accessToken(),
		account.accessToken(),
	]);
	expect(a).toBe(b);
	expect(openai.state.tokenRequests).toHaveLength(1);
	expect(await saved()).toContain(`"refreshToken":"${latest()}"`);
	// The renewed ID token has no nonce, so it must not be anywhere.
	expect(await saved()).not.toContain("eyJ");
	// A 401 forces a renewal, whatever the clock says.
	expect(await account.accessToken(a)).not.toBe(a);
	expect(openai.state.tokenRequests).toHaveLength(2);
});

test("no address ever carries an ID token", async () => {
	const { account, browser, folder } = await setUp();
	await account.signIn();
	await Bun.write(join(folder, "account"), "damaged");
	const next = await setUp({ folder });
	await next.account.signIn();
	for (const url of [...browser, ...next.browser])
		expect(url.searchParams.has("id_token_hint")).toBe(false);
});

test("an unusable refresh token ends the sign-in", async () => {
	const { account, saved } = await setUp();
	openai.state.expiresIn = 30;
	await account.signIn();
	openai.state.refreshError = "invalid_grant";
	await expect(account.accessToken()).rejects.toThrow(SignedOut);
	expect(account.state()).toEqual(out);
	expect(await saved()).toBe("");
	// The server session goes with it.
	await until(() => requests("logout").length);
	expect(requests("logout")).toHaveLength(1);
});

test("tokens renewed for an ended sign-in are revoked, not saved", async () => {
	const { account, saved } = await setUp();
	openai.state.expiresIn = 30;
	supabase.state.expiresIn = 30;
	await account.signIn();
	openai.state.refreshDelay = 100;
	const renewing = account.accessToken();
	renewing.catch(() => {});
	await until(() =>
		openai.state.tokenRequests.some(
			(sent) => sent.get("grant_type") === "refresh_token",
		),
	);
	supabase.state.refreshStatus = 400;
	await expect(ask(account)).rejects.toThrow(SignedOut);
	await expect(renewing).rejects.toThrow(SignedOut);
	expect(openai.state.revoked).toContain(latest());
	expect(await saved()).toBe("");
});

test("a renewal that can't be saved stays in use and is saved later", async () => {
	let full = false;
	const { account, saved } = await setUp({ cipher: failing(() => full) });
	supabase.state.expiresIn = 30;
	await account.signIn();
	supabase.state.expiresIn = 3600;
	full = true;
	const renewed = (await ask(account)).token;
	expect((await ask(account)).token).toBe(renewed);
	expect(requests("grant_type=refresh_token")).toHaveLength(1);
	full = false;
	await ask(account);
	expect(await saved()).toContain(`"accessToken":"${renewed}"`);
});

/** How many sign-outs are still to be finished. */
const left = (folder: string) =>
	readdirSync(folder).filter((name) => name.startsWith("account.revoking-"))
		.length;

test("signing out forgets, tells the windows, then revokes both", async () => {
	const seen: unknown[] = [];
	let folder = "";
	const made = await setUp({
		onChange: () =>
			seen.push([
				made.account.state().signedIn,
				existsSync(join(folder, "account")),
				openai.state.revoked.length + requests("logout").length,
			]),
	});
	const { account, store } = made;
	folder = made.folder;
	await account.signIn();
	seen.length = 0;
	expect(await account.signOut()).toEqual({ revoked: true, removed: true });
	expect(seen).toEqual([[false, false, 0]]);
	expect(openai.state.revoked).toEqual([latest()]);
	expect(requests("logout")).toHaveLength(1);
	expect(left(folder)).toBe(0);
	await expect(ask(account)).rejects.toThrow(SignedOut);
	expect(store.registration()).toMatchObject({
		clientId: CLIENT_ID,
		subject: "subject-owner",
	});
});

test("a sign-out that couldn't revoke is finished at the next start", async () => {
	const { account, folder } = await setUp();
	await account.signIn();
	openai.state.revokeStatus = 500;
	supabase.state.logout = () => 500;
	expect(await account.signOut()).toEqual({ revoked: false, removed: true });
	expect(left(folder)).toBe(1);

	openai.state.revokeStatus = 200;
	openai.state.revoked = [];
	supabase.reset();
	const next = await setUp({ folder });
	expect(next.account.state()).toEqual(out);
	await until(() => !left(folder));
	expect(openai.state.revoked).toEqual([latest()]);
	expect(requests("logout")).toHaveLength(1);
	expect(left(folder)).toBe(0);
}, 10_000);

test("signing out works when the Mac can no longer encrypt", async () => {
	let locked = false;
	const { account, folder } = await setUp({
		cipher: {
			...cipher,
			isEncryptionAvailable: () => !locked,
		},
	});
	await account.signIn();
	locked = true;
	expect(await account.signOut()).toEqual({ revoked: true, removed: true });
	expect(account.state()).toEqual(out);
	expect(existsSync(join(folder, "account"))).toBe(false);
});

test("signing out says when the sign-in couldn't be removed", async () => {
	const { account, folder } = await setUp();
	await account.signIn();
	await chmod(join(folder, "account"), 0o400);
	await chmod(folder, 0o500);
	try {
		expect(await account.signOut()).toEqual({ revoked: true, removed: false });
		expect(account.state()).toEqual(out);
	} finally {
		await chmod(folder, 0o700);
	}
});

test("an expired server token is renewed once so it can sign out", async () => {
	const { account } = await setUp();
	await account.signIn();
	const first = (await ask(account)).token;
	supabase.state.logout = (token) => (token === first ? 401 : 204);
	expect(await account.signOut()).toEqual({ revoked: true, removed: true });
	expect(requests("grant_type=refresh_token")).toHaveLength(1);
	expect(requests("logout")).toHaveLength(2);
});

test("signing out beats a sign-in, a renewal and an answer under way", async () => {
	const { account, saved } = await setUp();
	supabase.state.delay = 100;
	const signingIn = account.signIn();
	signingIn.catch(() => {});
	await until(() => requests("grant_type=id_token").length);
	await account.signOut();
	await expect(signingIn).rejects.toThrow("cancelled");
	expect(account.state()).toEqual(out);

	openai.state.expiresIn = 30;
	await account.signIn();
	openai.state.refreshDelay = 100;
	supabase.state.databaseDelay = 100;
	const renewing = account.accessToken();
	const asking = ask(account);
	renewing.catch(() => {});
	asking.catch(() => {});
	await until(
		() =>
			requests("/rest/v1/").length &&
			openai.state.tokenRequests.some(
				(sent) => sent.get("grant_type") === "refresh_token",
			),
	);
	await account.signOut();
	await expect(renewing).rejects.toThrow(SignedOut);
	await expect(asking).rejects.toThrow(SignedOut);
	expect(openai.state.revoked).toContain(latest());
	expect(await saved()).toBe("");
});

test("signing out with a locked keychain keeps the file to revoke later", async () => {
	const first = await setUp();
	await first.account.signIn();
	const { folder } = first;
	const locked = await setUp({
		folder,
		cipher: {
			...cipher,
			decryptString: () => {
				throw new Error("locked");
			},
		},
	});
	expect(await locked.account.signOut()).toEqual({
		revoked: false,
		removed: true,
	});
	expect(left(folder)).toBe(1);
	expect(openai.state.revoked).toEqual([]);
	// The keychain opens again, and the next start finishes the sign-out.
	await setUp({ folder });
	await until(() => !left(folder));
	expect(openai.state.revoked).toEqual([latest()]);
});

test("signing out when already signed out reports nothing left", async () => {
	const { account } = await setUp();
	expect(await account.signOut()).toEqual({ revoked: true, removed: true });
});

test("two sign-outs that fail are both finished at the next start", async () => {
	const { account, folder } = await setUp();
	openai.state.revokeStatus = 500;
	const tokens: string[] = [];
	for (let turn = 0; turn < 2; turn++) {
		await account.signIn();
		tokens.push(latest());
		await account.signOut();
	}
	expect(left(folder)).toBe(2);
	openai.state.revokeStatus = 200;
	openai.state.revoked = [];
	await setUp({ folder });
	await until(() => !left(folder));
	expect(openai.state.revoked.sort()).toEqual(tokens.sort());
}, 20_000);

test("signing out writes down what it gives up when the file is gone", async () => {
	const { account, folder, store } = await setUp();
	await account.signIn();
	await rm(join(folder, "account"));
	openai.state.revokeStatus = 500;
	expect((await account.signOut()).revoked).toBe(false);
	expect(owed(store).map((o) => o?.openai?.refreshToken)).toEqual([latest()]);
}, 10_000);

test("a renewal that was never saved is still revoked after an offline sign-out", async () => {
	let full = false;
	const { account, store } = await setUp({ cipher: failing(() => full) });
	openai.state.expiresIn = 30;
	await account.signIn();
	full = true;
	await account.accessToken();
	full = false;
	openai.state.revokeStatus = 500;
	await account.signOut();
	expect(owed(store).map((o) => o?.openai?.refreshToken)).toEqual([latest()]);
}, 10_000);

test("a file stays until both sides have confirmed", async () => {
	const { account, folder } = await setUp();
	await account.signIn();
	supabase.state.logout = () => 500;
	expect((await account.signOut()).revoked).toBe(false);
	expect(left(folder)).toBe(1);
	// Nor is it deleted by a start that confirms nothing.
	openai.state.revokeStatus = 500;
	openai.state.revoked = [];
	await setUp({ folder });
	await until(() => openai.state.revoked.length >= 3);
	await Bun.sleep(50);
	expect(left(folder)).toBe(1);
}, 10_000);

test("a server that can't be reached doesn't count as signed out", async () => {
	const gone = standInSupabase();
	const { account, folder } = await setUp({ server: gone.url });
	await account.signIn();
	gone.stop();
	expect((await account.signOut()).revoked).toBe(false);
	expect(left(folder)).toBe(1);
});

test("signing out leaves other devices signed in", async () => {
	const { account } = await setUp();
	await account.signIn();
	await account.signOut();
	expect(requests("logout")[0]?.path).toBe("/auth/v1/logout?scope=local");
});

test("a gateway refusing the key isn't a sign-out that worked", async () => {
	const { account, folder } = await setUp();
	await account.signIn();
	supabase.state.gateway = true;
	expect((await account.signOut()).revoked).toBe(false);
	expect(left(folder)).toBe(1);
});

test("send adds the key and token itself, and a caller can't", async () => {
	const { account } = await setUp();
	await account.signIn();
	await account.send("/rest/v1/notes", {
		method: "POST",
		body: '{"a":1}',
		headers: { APIKey: "mine", Authorization: "Bearer mine", prefer: "x" },
	});
	const [sent] = requests("/rest/v1/notes");
	expect(sent?.headers.get("apikey")).toBe("sb_publishable_test");
	expect(sent?.headers.get("authorization")).toStartWith(
		"Bearer server-access-",
	);
	expect(sent?.headers.get("prefer")).toBe("x");
	expect(sent?.body).toBe('{"a":1}');
});

test("send refuses other paths and redirects before a token goes anywhere", async () => {
	const { account } = await setUp();
	await account.signIn();
	supabase.state.requests = [];
	await expect(account.send("/rest/v1/../../auth/v1/user")).rejects.toThrow(
		"database path",
	);
	expect(supabase.state.requests).toHaveLength(0);
	await expect(account.send("/rest/v1/elsewhere")).rejects.toThrow();
});

test("auth calls go to the auth server with the person's token, and none signed out", async () => {
	const { account } = await setUp();
	await expect(account.auth("user/oauth/grants")).rejects.toThrow(SignedOut);
	await account.signIn();
	supabase.state.requests = [];
	await account.auth("user/oauth/grants");
	const [sent] = requests("/auth/v1/user/oauth/grants");
	expect(sent?.headers.get("authorization")).toStartWith(
		"Bearer server-access-",
	);
});

test("a 401 renews once for every caller and repeats once", async () => {
	const { account } = await setUp();
	await account.signIn();
	const first = (await ask(account)).token;
	supabase.state.rejected = (token) => token === first;
	supabase.state.refreshDelay = 50;
	supabase.state.requests = [];
	const [a, b] = await Promise.all([ask(account), ask(account)]);
	expect(a.token).toBe(b.token);
	expect(a.token).not.toBe(first);
	expect(requests("grant_type=refresh_token")).toHaveLength(1);
	expect(requests("/rest/v1/")).toHaveLength(4);

	supabase.state.rejected = () => true;
	supabase.state.requests = [];
	await expect(ask(account)).rejects.toThrow(SignedOut);
	expect(requests("/rest/v1/")).toHaveLength(2);
});

test("a server that won't renew ends the sign-in, an unreachable one doesn't", async () => {
	const { account } = await setUp();
	supabase.state.expiresIn = 30;
	await account.signIn();
	supabase.state.refreshStatus = 503;
	const failed = await ask(account).catch((error) => error);
	expect(failed).not.toBeInstanceOf(SignedOut);
	expect(account.state().signedIn).toBe(true);
	supabase.state.refreshStatus = 400;
	await expect(ask(account)).rejects.toThrow(SignedOut);
	expect(account.state()).toEqual(out);
	await expect(ask(account)).rejects.toThrow(SignedOut);
});

test("what arrives after the sign-in ended is not returned", async () => {
	const { account } = await setUp();
	openai.state.expiresIn = 30;
	await account.signIn();
	supabase.state.databaseDelay = 150;
	const asking = ask(account);
	asking.catch(() => {});
	await until(() => requests("/rest/v1/").length);
	openai.state.refreshError = "invalid_grant";
	await expect(account.accessToken()).rejects.toThrow(SignedOut);
	await expect(asking).rejects.toThrow(SignedOut);
});

/** What is written down as still to be revoked. */
const owed = (store: ReturnType<typeof createStore>) =>
	store.leftovers().map(({ secrets }) => secrets);

test("the windows are told after a sign-in", async () => {
	const told: unknown[] = [];
	const made = await setUp({
		onChange: () => told.push(made.account.state().signedIn),
	});
	await made.account.signIn();
	expect(told).toEqual([true]);
});

test("a gateway refusing the key doesn't end the sign-in", async () => {
	const { account } = await setUp();
	supabase.state.expiresIn = 30;
	await account.signIn();
	supabase.state.gateway = true;
	const failed = await ask(account).catch((error) => error);
	expect(failed).not.toBeInstanceOf(SignedOut);
	expect(account.state().signedIn).toBe(true);
	expect(openai.state.revoked).toEqual([]);
});

test("no sign-in call follows a redirect", async () => {
	for (const stand of [openai.state, supabase.state]) {
		const { account } = await setUp();
		stand.redirect = true;
		await expect(account.signIn()).rejects.toThrow();
		expect(account.state()).toEqual(out);
		stand.redirect = false;
	}
});

test("a sign-in reply that can't be read closes the session it opened", async () => {
	const { account } = await setUp();
	supabase.state.garbled = true;
	await expect(account.signIn()).rejects.toThrow("wasn't understood");
	const [closed] = requests("logout");
	expect(closed?.headers.get("authorization")).toBe(
		"Bearer server-access-garbled",
	);
});

test("a revoke that fails after a refused sign-in is written down", async () => {
	const { account, store } = await setUp();
	supabase.state.refusal = { status: 400, msg: "no" };
	openai.state.revokeStatus = 500;
	await expect(account.signIn()).rejects.toThrow("refused");
	expect(owed(store).map((o) => o?.openai?.refreshToken)).toEqual([latest()]);
}, 10_000);

test("so is one that fails after a cancel during the exchange", async () => {
	const { account, store } = await setUp();
	openai.state.exchangeDelay = 100;
	openai.state.revokeStatus = 500;
	const signingIn = account.signIn();
	signingIn.catch(() => {});
	await until(() => openai.state.tokenRequests.length);
	account.cancel();
	await expect(signingIn).rejects.toThrow("cancelled");
	expect(owed(store).map((o) => o?.openai?.refreshToken)).toEqual([latest()]);
}, 10_000);

test("and one for tokens renewed too late", async () => {
	const { account, store } = await setUp();
	openai.state.expiresIn = 30;
	supabase.state.expiresIn = 30;
	await account.signIn();
	openai.state.refreshDelay = 100;
	openai.state.revokeStatus = 500;
	const renewing = account.accessToken();
	renewing.catch(() => {});
	await until(() => openai.state.tokenRequests.length > 1);
	supabase.state.refreshStatus = 400;
	await expect(ask(account)).rejects.toThrow(SignedOut);
	await expect(renewing).rejects.toThrow(SignedOut);
	expect(owed(store).map((o) => o?.openai?.refreshToken)).toContain(latest());
}, 10_000);

test("a sign-in the keychain wouldn't open is set aside, not overwritten", async () => {
	const first = await setUp();
	await first.account.signIn();
	const old = latest();
	let locked = true;
	const next = await setUp({
		folder: first.folder,
		cipher: {
			...cipher,
			decryptString: (data) => {
				if (locked) throw new Error("locked");
				return cipher.decryptString(data);
			},
		},
	});
	locked = false;
	await next.account.signIn();
	expect(owed(next.store).map((o) => o?.openai?.refreshToken)).toEqual([old]);
});

test("what was written down is revoked at the next start", async () => {
	const { account, folder, store } = await setUp();
	supabase.state.refusal = { status: 400, msg: "no" };
	openai.state.revokeStatus = 500;
	await expect(account.signIn()).rejects.toThrow("refused");
	openai.state.revokeStatus = 200;
	openai.state.revoked = [];
	await setUp({ folder });
	await until(() => !owed(store).length);
	expect(openai.state.revoked).toEqual([latest()]);
}, 10_000);

test("the server comes from the build, with a publishable key only", () => {
	const url = "https://example.supabase.co";
	expect(readConfig(url, "sb_publishable_x")).toEqual({
		url,
		key: "sb_publishable_x",
	});
	expect(
		readConfig("http://127.0.0.1:54321", "sb_publishable_x"),
	).not.toBeNull();
	// Routes are added to the origin, so nothing else of the address may stay.
	for (const extra of ["/", "/path/", "?x=1", "#y"])
		expect(readConfig(url + extra, "sb_publishable_x")?.url).toBe(url);
	for (const [u, k] of [
		[url, "sb_secret_x"],
		[url, "eyJhbGciOiJIUzI1NiJ9.e30.x"],
		["http://example.com", "sb_publishable_x"],
		["not a url", "sb_publishable_x"],
		[undefined, undefined],
	])
		expect(readConfig(u, k)).toBeNull();
});

test("tokens saved for one project are never sent to another", async () => {
	const other = standInSupabase();
	// So its own tokens can't be mistaken for the first project's.
	other.state.issued = 100;
	const first = await setUp({ entered: true });
	await first.account.signIn();
	const issued = supabase.state.issued;
	const before = supabase.state.requests.length;

	const moved = await setUp({
		entered: true,
		folder: first.folder,
		server: other.url,
	});
	expect(moved.account.state()).toEqual(out);
	await expect(moved.account.send("/rest/v1/rpc/search")).rejects.toThrow(
		SignedOut,
	);
	// Signing in there moves the old sign-in aside, and doesn't end it there.
	await moved.account.signIn();
	await moved.account.signOut();
	await setUp({ entered: true, folder: first.folder, server: other.url });
	await Bun.sleep(50);
	const sent = JSON.stringify(
		other.state.requests.map((r) => [r.body, [...r.headers]]),
	);
	for (let n = 1; n <= issued; n++)
		expect(sent).not.toMatch(new RegExp(`server-(access|refresh)-${n}\\b`));
	expect(supabase.state.requests.length).toBe(before);
	other.stop();
});

test("a sign-out another project held back finishes when its own returns", async () => {
	const options: Parameters<typeof setUp>[0] = { entered: true };
	const { account, store } = await setUp(options);
	await account.signIn();
	options.server = "http://127.0.0.1:1";
	await account.signOut();
	expect(requests("logout").length).toBe(0);
	delete options.server;
	account.retry();
	await until(() => store.leftovers().length === 0);
	expect(requests("logout").length).toBe(1);
});

test("a request never goes to a project the sign-in isn't for", async () => {
	const other = standInSupabase();
	const options: Parameters<typeof setUp>[0] = { entered: true };
	const { account } = await setUp(options);
	await account.signIn();
	options.server = other.url;
	await expect(account.send("/rest/v1/rpc/search")).rejects.toThrow(SignedOut);
	expect(other.state.requests).toEqual([]);
	other.stop();
});

test("what a failed sign-in was issued is kept for its own project", async () => {
	const { account, store } = await setUp({ entered: true });
	supabase.state.logout = () => 500;
	store.save = () => {
		throw new Error("no room");
	};
	await expect(account.signIn()).rejects.toThrow("no room");
	const [left] = store.leftovers();
	expect(left?.secrets?.project).toBe(supabase.url);
});

test("a sign-in saved before projects were recorded", async () => {
	const first = await setUp();
	await first.account.signIn();
	const old = JSON.parse(await first.saved());
	delete old.project;
	first.store.save(old);
	// Kept by a build with a project of its own, not by one that was told it.
	const entered = await setUp({ entered: true, folder: first.folder });
	expect(entered.account.state()).toEqual(out);
	const built = await setUp({ folder: first.folder });
	expect(built.account.state().signedIn).toBe(true);
	expect(JSON.parse(await built.saved()).project).toBe(supabase.url);
});

test("hosted Google sign-in exchanges only the current browser callback and persists the server session", async () => {
	const folder = await mkdtemp(join(tmpdir(), "scrubjay-google-"));
	const exchanges: unknown[] = [];
	let challenge: string | null = null;
	const project = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			const url = new URL(request.url);
			if (
				url.pathname === "/auth/v1/token" &&
				url.searchParams.get("grant_type") === "pkce"
			) {
				const body = await request.json();
				exchanges.push(body);
				if (
					body.auth_code !== "right-code" ||
					createHash("sha256")
						.update(body.code_verifier)
						.digest("base64url") !== challenge
				)
					return new Response(null, { status: 400 });
				return Response.json({
					access_token: "server-access",
					refresh_token: "server-refresh",
					expires_in: 3600,
					user: {
						id: "aaaaaaaa-0000-4000-8000-00000000000a",
						email: "owner@example.com",
					},
					provider_token: "unused-google-token",
				});
			}
			return new Response(null, { status: 404 });
		},
	});
	try {
		const store = createStore(folder, cipher);
		const account = createAccount({
			provider: openai.provider,
			google: true,
			store,
			config: () => ({ url: project.url.origin, key: "sb_publishable_test" }),
			openBrowser: async (url) => {
				const login = new URL(url);
				expect(login.origin).toBe(project.url.origin);
				expect(login.pathname).toBe("/auth/v1/authorize");
				expect(login.searchParams.get("provider")).toBe("google");
				challenge = login.searchParams.get("code_challenge");
				const callback = new URL(login.searchParams.get("redirect_to") ?? "");
				callback.searchParams.set("code", "wrong-code");
				const wrong = new URL(callback);
				wrong.searchParams.set("state", "wrong-state");
				expect((await fetch(wrong)).status).toBe(400);
				expect(exchanges).toHaveLength(0);
				callback.searchParams.set("code", "right-code");
				expect((await fetch(callback)).status).toBe(200);
			},
			onChange: () => {},
		});
		accounts.push(account);
		expect(await account.signIn()).toEqual({
			signedIn: true,
			email: "owner@example.com",
		});
		expect(exchanges).toHaveLength(1);
		expect(store.load()?.server.accessToken).toBe("server-access");
		expect(store.load()?.openai).toBeNull();
		expect(account.localOwner()).toBe(
			"supabase:aaaaaaaa-0000-4000-8000-00000000000a",
		);
		expect(JSON.stringify(store.load())).not.toContain("unused-google-token");
	} finally {
		project.stop(true);
		await rm(folder, { recursive: true, force: true });
	}
});
