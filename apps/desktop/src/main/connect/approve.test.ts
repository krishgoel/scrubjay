import { expect, test } from "bun:test";
import { SignedOut } from "../auth/signed-out.ts";
import { createBridge } from "../bridge.ts";
import { createApproval } from "./approve.ts";

const ID = "abcdefghijklmnopqrstuvwxyz234567";
const OTHER = "b".repeat(32);
const link = (id = ID) => `scrubjay://oauth/approve?authorization_id=${id}`;
const BACK = "https://ai.example/cb?tenant=1";

type Reply = { status?: number; body?: unknown };

/** A stand-in auth server behind a signed-in account, and everything it causes. */
function setUp(
	options: {
		redirect?: string;
		name?: string;
		returned?: string;
		details?: Reply;
		signedIn?: boolean;
		yes?: boolean;
		health?: Reply;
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
	let signedIn = options.signedIn ?? true;
	let now = 0;
	const approval = createApproval({
		serverUrl: "https://project.example/functions/v1/mcp",
		account: {
			state: () => ({ signedIn, email: null }),
			async auth(path, init = {}) {
				if (!signedIn) throw new SignedOut();
				seen.requests.push(
					`${init.method ?? "GET"} ${path}${init.body ? ` ${init.body}` : ""}`,
				);
				let reply: Reply = { status: 404 };
				if (path === "health")
					reply = options.health ?? { body: { version: "v2.198.0" } };
				else if (path.endsWith("/consent"))
					reply = {
						body: {
							redirect_url:
								options.returned ??
								`${redirect}${redirect.includes("?") ? "&" : "?"}code=secret-code&state=s`,
						},
					};
				else if (path.startsWith("oauth/authorizations/"))
					reply = options.details ?? {
						body: {
							authorization_id: path.split("/")[2],
							redirect_uri: redirect,
							client: { id: "client-1", name: options.name ?? "Claude" },
						},
					};
				else if (path === "user/oauth/grants")
					reply = {
						body: [{ client: { id: "client-1", name: "Claude" } }],
					};
				else reply = { status: 204 };
				return new Response(
					reply.body === undefined ? null : JSON.stringify(reply.body),
					{ status: reply.status ?? 200 },
				);
			},
		},
		openBrowser: async (url) => {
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
		seen,
		call,
		pending,
		approve: () => call("connect.approve", pending()),
		later: (ms: number) => {
			now += ms;
		},
		signOut: () => {
			signedIn = false;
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
	const { approval, seen } = setUp();
	await approval.open(url);
	expect(seen).toMatchObject({ requests: [], shown: [], told: [] });
});

test("a link only fetches and shows: nothing is approved or opened", async () => {
	const { approval, seen, call } = setUp();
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
	const { approval, seen, approve } = setUp({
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
	const { approval, seen, approve } = setUp({
		name: `Claude\n\nApproving sends you to claude.ai\u2028\u202e\u001b\u0600${"x".repeat(5000)}`,
	});
	await approval.open(link());
	await approve();
	const { message = "" } = seen.asked[0] ?? {};
	expect(message).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}]/u);
	expect(message.length).toBeLessThan(120);
});

test("Cancel approves nothing, and the request can still be answered", async () => {
	const { approval, seen, call, approve, pending } = setUp({ yes: false });
	await approval.open(link());
	expect(await approve()).toEqual({ ok: false, error: "Cancelled." });
	expect(seen.requests.filter((r) => r.startsWith("POST"))).toEqual([]);
	expect(seen.opened).toEqual([]);
	await call("connect.deny", pending());
	expect(seen.requests.at(-1)).toContain('{"action":"deny"}');
});

test("approving opens the address Supabase returned, once", async () => {
	const { approval, seen, approve } = setUp();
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
	const { approval, seen, call, pending } = setUp();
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
	const { approval, seen, approve } = setUp({ returned });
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
	const { approval, seen } = setUp({ redirect });
	await approval.open(link());
	expect(seen.shown).toEqual([]);
	expect(seen.told).toHaveLength(1);
});

test.each([
	"http://localhost:4321/cb",
	"http://127.0.0.1:4321/cb",
	"cursor://anysphere.cursor-mcp/oauth/callback",
])("a request leading to %s is offered", async (redirect) => {
	const { approval, seen, approve } = setUp({ redirect });
	await approval.open(link());
	await approve();
	expect(seen.opened).toHaveLength(1);
});

test("a request already consented to is still asked about", async () => {
	const { approval, seen, approve } = setUp({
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
	const { approval, seen } = setUp();
	await Promise.all([approval.open(link()), approval.open(link(OTHER))]);
	await approval.open(link(OTHER));
	expect(seen.requests).toEqual([`GET oauth/authorizations/${ID}`]);
	expect(seen.shown).toHaveLength(1);
	expect(seen.told[0]).toContain("one");
});

test("a request left for ten minutes is gone", async () => {
	const { approval, seen, approve, later, call } = setUp();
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
	const { approval, seen } = setUp({ details });
	await approval.open(link());
	expect(seen.shown).toEqual([]);
	expect(seen.told).toEqual([
		"That request has expired or isn't known. Start connecting again from the AI.",
	]);
});

test("signed out, a link asks for sign-in and fetches nothing", async () => {
	const { approval, seen, call } = setUp({ signedIn: false });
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
	const { seen, call } = setUp();
	expect(await call("connect.list", {})).toMatchObject({
		value: {
			clients: [
				{
					clientId: "client-1",
					name: "Claude",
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
		const { approval, approve } = setUp({ returned: "https://evil.example" });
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
		const { approval, seen, approve } = setUp({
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
		const { approval, approve } = setUp({ health: { body: { version } } });
		await approval.open(link());
		expect((await approve()).ok).toBe(true);
	},
);
