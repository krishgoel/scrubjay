import { expect, test } from "bun:test";
import { createBridge, type Handlers, UserError } from "./bridge.ts";
import { externalUrl, resolveAsset } from "./urls.ts";

const window = { url: "app://scrubjay/index.html#window", isMainFrame: true };
const memory = { id: "mem_000000000001", version: 1 };

function bridge(handlers: Handlers, approve = true) {
	const asked: string[] = [];
	const call = createBridge({
		handlers,
		describe: {},
		confirm: async (question) => {
			asked.push(question.message);
			return approve;
		},
	});
	return { asked, call };
}

test("only contract calls from the app's own main frame run", async () => {
	let ran = 0;
	const { call } = bridge({
		"auth.state": async () => {
			ran++;
			return { signedIn: false, email: null };
		},
	});
	for (const sender of [
		{ url: "https://evil.example/", isMainFrame: true },
		{ url: "app://evil/index.html", isMainFrame: true },
		{ url: "file:///tmp/index.html", isMainFrame: true },
		{ url: window.url, isMainFrame: false },
	])
		expect((await call(sender, "auth.state", {})).ok).toBe(false);
	for (const name of ["shell.open", "toString", "__proto__", 7])
		expect((await call(window, name, {})).ok).toBe(false);
	expect((await call(window, "auth.state", { extra: 1 })).ok).toBe(false);
	expect(ran).toBe(0);
	expect((await call(window, "auth.state", {})).ok).toBe(true);
});

test("answers that break the contract and internal errors never reach the window", async () => {
	const { call } = bridge({
		"auth.state": async () =>
			({ signedIn: true, email: null, accessToken: "secret-value" }) as never,
		"auth.signIn": async () => {
			throw new Error("secret-value");
		},
		"auth.cancel": async () => {
			throw new UserError("Sign-in was cancelled.");
		},
	});
	for (const name of ["auth.state", "auth.signIn"]) {
		const reply = await call(window, name, {});
		expect(reply.ok).toBe(false);
		expect(JSON.stringify(reply)).not.toContain("secret-value");
	}
	expect(await call(window, "auth.cancel", {})).toEqual({
		ok: false,
		error: "Sign-in was cancelled.",
	});
});

test("a window can't forget a memory or edit instructions on its own", async () => {
	let ran = 0;
	const run = async () => {
		ran++;
		return {};
	};
	const handlers = {
		"memories.forget": run,
		"connect.applyInstructions": run,
		"connect.approve": run,
	};
	const declined = bridge(handlers, false);
	await declined.call(window, "memories.forget", memory);
	await declined.call(window, "connect.applyInstructions", { target: "codex" });
	expect(declined.asked).toHaveLength(2);
	// With nothing to show the user, a confirmed call is refused.
	await declined.call(window, "connect.approve", { requestId: "a" });
	expect(ran).toBe(0);

	const accepted = bridge(handlers);
	expect((await accepted.call(window, "memories.forget", memory)).ok).toBe(
		true,
	);
	expect(ran).toBe(1);
});

test("a call another lane owns says it isn't ready", async () => {
	const { asked, call } = bridge({});
	expect(await call(window, "memories.forget", memory)).toEqual({
		ok: false,
		error: "That isn't ready yet.",
	});
	expect(asked).toEqual([]);
});

test("the app serves only its own files", () => {
	const root = "/app/out/renderer";
	expect(resolveAsset(root, "app://scrubjay/index.html")).toBe(
		`${root}/index.html`,
	);
	for (const url of [
		"app://scrubjay/..%2f..%2fmain%2findex.js",
		"app://scrubjay/%2e%2e%2fmain/index.js",
		"app://scrubjay/..%2frenderer-other%2fx.js",
		"app://scrubjay/%E0%A4%A",
		"app://other/index.html",
	])
		expect(resolveAsset(root, url)).toBeNull();
});

test("only plain web links leave the app, as parsed", () => {
	expect(externalUrl("https://example.com/a")).toBe("https://example.com/a");
	expect(externalUrl("http://example.com/a")).toBe("http://example.com/a");
	// What opens is what was parsed, not the string as written.
	expect(externalUrl(" HTTPS://Example.com ")).toBe("https://example.com/");
	for (const url of [
		"mailto:someone@example.com",
		"file:///etc/passwd",
		"javascript:alert(1)",
		"data:text/html,x",
		"scrubjay://oauth/approve",
		"smb://host/share",
		"https://user@example.com/",
		"http://user:secret@example.com/",
		"https://:secret@example.com/",
		"not a url",
	])
		expect(externalUrl(url)).toBeNull();
});
