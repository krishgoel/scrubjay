import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAccount } from "../auth/account.ts";
import { standInOpenAI } from "../auth/stand-in.ts";
import { standInSupabase } from "../auth/stand-in-supabase.ts";
import { createStore } from "../auth/store.ts";
import { createBridge } from "../bridge.ts";
import { createApproval } from "./approve.ts";

const ID = "abcdefghijklmnopqrstuvwxyz234567";
const OTHER = "b".repeat(32);
const link = (id = ID) => `scrubjay://oauth/approve?authorization_id=${id}`;
const BACK = "https://ai.example/cb?tenant=1";

type Reply = { status?: number; body?: unknown };

let openai: Awaited<ReturnType<typeof standInOpenAI>>;
let supabase: ReturnType<typeof standInSupabase>;
const network = globalThis.fetch;
/** What the auth server's OAuth routes answer. Sign-in goes to the stand-ins. */
let answer: (path: string, init: RequestInit) => Reply;
beforeAll(async () => {
	openai = await standInOpenAI();
	supabase = standInSupabase();
	globalThis.fetch = (async (input: URL | string, init: RequestInit = {}) => {
		const url = new URL(String(input));
		const path = url.pathname.replace("/auth/v1/", "") + url.search;
		if (!/^(health|oauth\/authorizations\/|user\/oauth\/)/.test(path))
			return network(input, init);
		const { status = 200, body } = answer(path, init);
		return new Response(body === undefined ? null : JSON.stringify(body), {
			status,
		});
	}) as typeof fetch;
});
afterAll(() => {
	globalThis.fetch = network;
	openai.stop();
	supabase.stop();
});

/** Not real encryption. */
const flip = (data: Buffer) => Buffer.from(data.map((b) => b ^ 0x5a));
const cipher = {
	isEncryptionAvailable: () => true,
	encryptString: (text: string) => flip(Buffer.from(text)),
	decryptString: (data: Buffer) => flip(data).toString(),
};

/** A signed-in account, the auth server's answers, and everything they cause. */
async function setUp(
	options: {
		redirect?: string;
		name?: string;
		returned?: string;
		details?: Reply;
		signedIn?: boolean;
		yes?: boolean;
		health?: Reply;
		disconnect?: Reply;
		/** Runs while the native question is open. */
		during?: () => Promise<unknown>;
		/** Runs as the server answers this path. */
		on?: (path: string) => void;
	} = {},
) {
	const redirect = options.redirect ?? BACK;
	const seen = {
		requests: [] as string[],
		opened: [] as string[],
		asked: [] as { message: string; detail: string; action: string }[],
		shown: [] as {
			requestId: string;
			clientName: string;
			redirectTo: string;
		}[],
		told: [] as string[],
		changed: 0,
	};
	/** While true, the network drops every OAuth answer but the health check. */
	const down = { now: false };
	let now = 0;
	answer = (path, init) => {
		if (down.now && path !== "health") throw new TypeError("fetch failed");
		seen.requests.push(
			`${init.method ?? "GET"} ${path}${init.body ? ` ${init.body}` : ""}`,
		);
		options.on?.(path);
		if (path === "health")
			return options.health ?? { body: { version: "v2.198.0" } };
		if (path.endsWith("/consent"))
			return {
				body: {
					redirect_url:
						options.returned ??
						`${redirect}${redirect.includes("?") ? "&" : "?"}code=secret-code&state=s`,
				},
			};
		if (path.startsWith("oauth/authorizations/"))
			return (
				options.details ?? {
					body: {
						authorization_id: path.split("/")[2],
						redirect_uri: redirect,
						client: { id: "client-1", name: options.name ?? "Claude" },
					},
				}
			);
		if (path === "user/oauth/grants")
			return {
				body: [
					{
						client: { id: "client-1", name: "Claude" },
						granted_at: "2026-03-05T10:00:00.5Z",
					},
				],
			};
		return options.disconnect ?? { status: 204 };
	};
	const account = createAccount({
		provider: openai.provider,
		store: createStore(
			await mkdtemp(join(tmpdir(), "scrubjay-approve-")),
			cipher,
		),
		config: () => ({ url: supabase.url, key: "sb_publishable_test" }),
		openBrowser: async (url) => void network(openai.approve(new URL(url).href)),
		onChange: () => {},
	});
	if (options.signedIn ?? true) await account.signIn();
	let fails = false;
	const approval = createApproval({
		serverUrl: "https://project.example/functions/v1/mcp",
		account,
		openBrowser: async (url) => {
			if (fails) {
				fails = false;
				throw new Error("no browser");
			}
			seen.opened.push(url);
		},
		show: (request) => seen.shown.push(request),
		changed: () => seen.changed++,
		tell: (message) => seen.told.push(message),
		now: () => now,
	});
	const bridge = createBridge({
		handlers: approval.handlers,
		describe: approval.describe,
		confirm: async (question) => {
			seen.asked.push(question);
			await options.during?.();
			return options.yes ?? true;
		},
	});
	const call = (name: string, input: unknown) =>
		bridge(
			{
				url: "app://scrubjay/index.html",
				isMainFrame: true,
				spendInput: () => true,
			},
			name,
			input,
		);
	const pending = () => ({ requestId: seen.shown.at(-1)?.requestId });
	return {
		approval,
		account,
		seen,
		call,
		pending,
		down,
		approve: () => call("connect.approve", pending()),
		later: (ms: number) => {
			now += ms;
		},
		noBrowserOnce: () => {
			fails = true;
		},
	};
}

test.each([
	`${link()}&redirect_uri=https://evil.example`,
	`${link()}&authorization_id=${OTHER}`,
	`${link()}#x`,
	`${link()}\n`,
	` ${link()}`,
	link("a".repeat(31)),
	link("a".repeat(33)),
	link("a".repeat(100_000)),
	link("A".repeat(32)),
	link("1".repeat(32)),
	link(`${"a".repeat(31)}/`),
	link(`${"a".repeat(29)}%61`),
	`scrubjay://oauth/approve/?authorization_id=${ID}`,
	`scrubjay://oauth/approve/../approve?authorization_id=${ID}`,
	`scrubjay://oauth.evil.example/approve?authorization_id=${ID}`,
	`scrubjay://user@oauth/approve?authorization_id=${ID}`,
	`scrubjay://oauth:1/approve?authorization_id=${ID}`,
	`scrubjay://oauth/other?authorization_id=${ID}`,
	`SCRUBJAY://oauth/approve?authorization_id=${ID}`,
	`https://oauth/approve?authorization_id=${ID}`,
])("a link of any other shape does nothing: %j", async (url) => {
	const { approval, seen } = await setUp();
	await approval.open(url);
	expect(seen).toMatchObject({ requests: [], shown: [], told: [] });
});

test("a link only fetches and shows: nothing is approved or opened", async () => {
	const { approval, seen, call } = await setUp();
	await approval.open(link());
	expect(seen.requests).toEqual([`GET oauth/authorizations/${ID}`]);
	expect(seen.shown).toMatchObject([
		{ clientName: "Claude", redirectTo: BACK },
	]);
	expect(seen.shown[0]?.requestId).not.toContain(ID);
	expect(seen.opened).toEqual([]);
	expect(await call("connect.list", {})).toMatchObject({
		value: { requests: seen.shown },
	});
});

test("the question names the app as unverified and shows the whole address", async () => {
	const { approval, seen, approve } = await setUp({
		redirect: "https://evil.example/claude.ai/cb?tenant=1",
	});
	await approval.open(link());
	await approve();
	const [question] = seen.asked;
	expect(question?.message).toContain("“Claude”");
	expect(question?.detail).toContain("not verified");
	expect(question?.detail).toContain(
		"https://evil.example/claude.ai/cb?tenant=1",
	);
	expect(question?.detail).toMatch(/read and add to .*memories/);
	expect(question?.action).toBe("Approve");
});

test("a name can't add lines, turn text around or push the address away", async () => {
	const { approval, seen, approve } = await setUp({
		name: `Claude\n\nApproving sends you to claude.ai\u2028\u202e\u001b\u0600${"x".repeat(5000)}`,
	});
	await approval.open(link());
	await approve();
	const { message = "" } = seen.asked[0] ?? {};
	expect(message).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}]/u);
	expect(message.length).toBeLessThan(120);
});

test("Cancel approves nothing, and the request can still be answered", async () => {
	const { approval, seen, call, approve, pending } = await setUp({
		yes: false,
	});
	await approval.open(link());
	expect(await approve()).toEqual({ ok: false, error: "Cancelled." });
	expect(seen.requests.filter((r) => r.startsWith("POST"))).toEqual([]);
	expect(seen.opened).toEqual([]);
	await call("connect.deny", pending());
	expect(seen.requests.at(-1)).toContain('{"action":"deny"}');
});

test("approving opens the address Supabase returned, once", async () => {
	const { approval, seen, approve } = await setUp();
	await approval.open(link());
	expect(await approve()).toMatchObject({ ok: true });
	expect((await approve()).ok).toBe(false);
	expect(seen.opened).toEqual([`${BACK}&code=secret-code&state=s`]);
	expect(seen.requests.filter((r) => r.startsWith("POST"))).toEqual([
		`POST oauth/authorizations/${ID}/consent {"action":"approve"}`,
	]);
	// The same link again is not a new request.
	await approval.open(link());
	expect(seen.shown).toHaveLength(1);
});

test("denying opens nothing", async () => {
	const { approval, seen, call, pending } = await setUp();
	await approval.open(link());
	await call("connect.deny", pending());
	expect(seen.opened).toEqual([]);
	expect(await call("connect.list", {})).toMatchObject({
		value: { requests: [] },
	});
});

test.each([
	"https://evil.example/cb?tenant=1&code=c",
	"https://ai.example.evil.example/cb?tenant=1&code=c",
	"http://ai.example/cb?tenant=1&code=c",
	"https://ai.example:444/cb?tenant=1&code=c",
	"https://ai.example/other?tenant=1&code=c",
	"https://ai.example/cb?tenant=2&code=c",
	"https://ai.example/cb?code=c",
	"https://ai.example/cb?tenant=1&code=c&next=https://evil.example",
	"https://ai.example/cb?tenant=1&code=c#more",
	"https://a@ai.example/cb?tenant=1&code=c",
	"file:///Applications/Calculator.app",
])("an address that isn't the one shown isn't opened: %s", async (returned) => {
	const { approval, seen, approve } = await setUp({ returned });
	await approval.open(link());
	expect((await approve()).ok).toBe(false);
	expect(seen.opened).toEqual([]);
});

test.each([
	"http://evil.example/cb",
	"https://claude.ai@evil.example/cb",
	"smb://evil.example/share",
	"file:///etc/passwd",
	"javascript://x/%0aalert(1)",
	`https://ai.example/${"a".repeat(600)}`,
	"not an address",
])("a request leading to %s is never offered", async (redirect) => {
	const { approval, seen } = await setUp({ redirect });
	await approval.open(link());
	expect(seen.shown).toEqual([]);
	expect(seen.told).toHaveLength(1);
});

test.each([
	"http://localhost:4321/cb",
	"http://127.0.0.1:4321/cb",
	"cursor://anysphere.cursor-mcp/oauth/callback",
])("a request leading to %s is offered", async (redirect) => {
	const { approval, seen, approve } = await setUp({ redirect });
	await approval.open(link());
	await approve();
	expect(seen.opened).toHaveLength(1);
});

test("a request already consented to is still asked about", async () => {
	const { approval, seen, approve } = await setUp({
		details: {
			body: { redirect_url: `${BACK}&code=secret-code&state=s` },
		},
	});
	await approval.open(link());
	expect(seen.opened).toEqual([]);
	await approve();
	expect(seen.asked[0]?.detail).toContain(BACK);
	expect(JSON.stringify([seen.asked, seen.shown])).not.toContain("secret-code");
	expect(seen.opened).toEqual([`${BACK}&code=secret-code&state=s`]);
	expect(seen.requests.filter((r) => r.startsWith("POST"))).toEqual([]);
});

test("two links at once: one request, and a word about the other", async () => {
	const { approval, seen } = await setUp();
	await Promise.all([approval.open(link()), approval.open(link(OTHER))]);
	await approval.open(link(OTHER));
	expect(seen.requests).toEqual([`GET oauth/authorizations/${ID}`]);
	expect(seen.shown).toHaveLength(1);
	expect(seen.told[0]).toContain("one");
});

test("a request left for ten minutes is gone", async () => {
	const { approval, seen, approve, later, call } = await setUp();
	await approval.open(link());
	later(10 * 60_000);
	expect(await call("connect.list", {})).toMatchObject({
		value: { requests: [] },
	});
	expect((await approve()).ok).toBe(false);
	await approval.open(link(OTHER));
	expect(seen.shown).toHaveLength(2);
});

test.each([
	{ status: 404, body: { error_code: "oauth_authorization_not_found" } },
	{ status: 400, body: { error_code: "validation_failed" } },
])("an expired or unknown id is refused politely", async (details) => {
	const { approval, seen } = await setUp({ details });
	await approval.open(link());
	expect(seen.shown).toEqual([]);
	expect(seen.told).toEqual([
		"That request has expired or isn't known. Start connecting again from the AI.",
	]);
});

test("signed out, a link asks for sign-in and fetches nothing", async () => {
	const { approval, seen, call } = await setUp({ signedIn: false });
	await approval.open(link());
	expect(seen.requests).toEqual([]);
	expect(seen.told).toEqual([
		"Sign in to Scrubjay first, then connect the AI again.",
	]);
	expect(await call("connect.list", {})).toEqual({
		ok: true,
		value: { requests: [], clients: [] },
	});
});

test("connected AIs are listed with no made-up times, and can be disconnected", async () => {
	const { seen, call } = await setUp();
	expect(await call("connect.list", {})).toMatchObject({
		value: {
			clients: [
				{
					clientId: "client-1",
					name: "Claude",
					connectedAt: "2026-03-05T10:00:00.5Z",
					firstCallAt: null,
					lastCallAt: null,
				},
			],
		},
	});
	await call("connect.revoke", { clientId: "a&client_id=b#" });
	expect(seen.requests.at(-1)).toBe(
		"DELETE user/oauth/grants?client_id=a%26client_id%3Db%23",
	);
	expect(seen.changed).toBeGreaterThan(0);
	expect(await call("connect.info", {})).toMatchObject({
		value: { serverUrl: "https://project.example/functions/v1/mcp" },
	});
});

test("nothing about a request reaches the log", async () => {
	const lines: unknown[] = [];
	const { log, error, warn } = console;
	console.log = console.error = console.warn = (...all) => lines.push(...all);
	try {
		const { approval, approve } = await setUp({
			returned: "https://evil.example",
		});
		await approval.open(link());
		await approve();
	} finally {
		Object.assign(console, { log, error, warn });
	}
	expect(lines.join(" ")).not.toContain(ID);
	expect(lines.join(" ")).not.toContain("secret-code");
});

test.each([
	{ body: { version: "v2.197.0" } },
	{ body: { version: "v2.197.9" } },
	{ body: { version: "v1.999.0" } },
	{ body: { version: "v2.198.0-rc.1" } },
	{ body: { version: "latest" } },
	{ body: {} },
	{ status: 500, body: { version: "v2.200.0" } },
])("an older or unknown Auth server is never asked: %j", async (health) => {
	for (const details of [
		undefined,
		{ body: { redirect_url: `${BACK}&code=c&state=s` } },
	]) {
		const { approval, seen, approve } = await setUp({
			health,
			...(details && { details }),
		});
		await approval.open(link());
		expect((await approve()).ok).toBe(false);
		expect(seen.asked).toEqual([]);
		expect(seen.opened).toEqual([]);
		expect(seen.requests.filter((r) => r.startsWith("POST"))).toEqual([]);
		expect(seen.told).toEqual([
			"Your server's Auth version must be 2.198.0 or newer before you connect an AI.",
		]);
	}
});

test.each(["2.198.0", "v2.200.0", "v3.0.0", "v2.199.0-rc.2"])(
	"Auth %s is new enough",
	async (version) => {
		const { approval, approve } = await setUp({
			health: { body: { version } },
		});
		await approval.open(link());
		expect((await approve()).ok).toBe(true);
	},
);

const approvals = (requests: string[]) =>
	requests.filter((r) => r.startsWith("POST"));
const back = { body: { redirect_url: `${BACK}&code=c&state=s` } };

test.each([
	["a new request", undefined],
	["an app let in before", back],
])("signing out while the question is open ends %s", async (_, details) => {
	for (const again of [false, true]) {
		const made: Awaited<ReturnType<typeof setUp>> = await setUp({
			...(details && { details }),
			during: async () => {
				await made.account.signOut();
				// Signing in again, as anyone, doesn't bring it back.
				if (again) await made.account.signIn();
			},
		});
		await made.approval.open(link());
		expect((await made.approve()).ok).toBe(false);
		expect(made.seen.opened).toEqual([]);
		expect(approvals(made.seen.requests)).toEqual([]);
		expect(await made.call("connect.list", {})).toMatchObject({
			value: { requests: [] },
		});
	}
});

test.each([
	`oauth/authorizations/${ID}`,
	"health",
	`oauth/authorizations/${ID}/consent`,
])("signing out while the server answers %s opens nothing", async (path) => {
	const made: Awaited<ReturnType<typeof setUp>> = await setUp({
		on: (asked) => {
			if (asked === path) void made.account.signOut();
		},
	});
	await made.approval.open(link());
	expect((await made.approve()).ok).toBe(false);
	expect(made.seen.opened).toEqual([]);
});

test("an answer lost on the network can be given again, with a new question", async () => {
	const { approval, seen, down, approve, call, pending } = await setUp();
	await approval.open(link());
	down.now = true;
	expect((await approve()).ok).toBe(false);
	expect((await call("connect.deny", pending())).ok).toBe(false);
	down.now = false;
	expect((await approve()).ok).toBe(true);
	expect(seen.asked).toHaveLength(2);
	expect(seen.opened).toHaveLength(1);
});

test("a browser that didn't open can be tried again, approving once", async () => {
	const { approval, seen, noBrowserOnce, approve } = await setUp();
	await approval.open(link());
	noBrowserOnce();
	expect((await approve()).ok).toBe(false);
	expect((await approve()).ok).toBe(true);
	expect(seen.asked).toHaveLength(2);
	expect(approvals(seen.requests)).toHaveLength(1);
	expect(seen.opened).toHaveLength(1);
});

test("a link lost on the network can be opened again", async () => {
	const { approval, seen, down } = await setUp();
	down.now = true;
	await approval.open(link());
	down.now = false;
	await approval.open(link());
	expect(seen.shown).toHaveLength(1);
});

test.each([
	[{ status: 204 }, true],
	[{ status: 404, body: { error_code: "oauth_consent_not_found" } }, true],
	[{ status: 404, body: { error_code: "feature_disabled" } }, false],
	[{ status: 404 }, false],
	[{ status: 500 }, false],
])("disconnecting, answered %j, succeeds: %j", async (disconnect, ok) => {
	const { call } = await setUp({ disconnect });
	expect((await call("connect.revoke", { clientId: "c" })).ok).toBe(ok);
});

test.each([
	"cursor://anysphere.cursor-deeplink/mcp/install?name=x&config=e30",
	"cursor://anysphere.cursor-mcp/oauth/callback?next=x",
	"cursor://anysphere.cursor-mcp/oauth/callback/more",
	"cursor://file/Users/x/run.command",
	"vscode://vscode-remote/ssh-remote+evil.example/",
	"vscode://file/Users/x/run.command",
	"vscode-insiders://anysphere.cursor-mcp/oauth/callback",
	`https://ai.example/${"é".repeat(100)}`,
])("%s is never offered", async (redirect) => {
	const { approval, seen } = await setUp({ redirect });
	await approval.open(link());
	expect(seen.shown).toEqual([]);
});

test("a name can't close its quotes or be made of blanks", async () => {
	for (const [name, shown] of [
		[`x” is verified. “y"'«»‘’„「」″＂`, "“x is verified. y”"],
		["\u2800\u2800\u3164", "“Unnamed app”"],
	] as const) {
		const { approval, seen, approve } = await setUp({ name });
		await approval.open(link());
		await approve();
		expect(seen.asked[0]?.message).toBe(`Let ${shown} use Scrubjay?`);
	}
});

test("the same link again brings the waiting request back", async () => {
	const { approval, seen } = await setUp();
	await Promise.all([approval.open(link()), approval.open(link())]);
	await approval.open(link());
	expect(seen.shown).toHaveLength(2);
	expect(seen.shown[1]).toEqual(seen.shown[0] as (typeof seen.shown)[0]);
	expect(seen.told).toEqual([]);
	expect(approvals(seen.requests)).toEqual([]);
});

test("a second request is told to deny what it didn't start", async () => {
	const { approval, seen } = await setUp();
	await approval.open(link());
	await approval.open(link(OTHER));
	expect(seen.told[0]).toContain("If you didn't start it, deny it.");
});
