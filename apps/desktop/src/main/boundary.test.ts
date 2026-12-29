import { expect, test } from "bun:test";
import { createBridge, type Handlers, senderOf, UserError } from "./bridge.ts";
import { ask } from "./confirm.ts";
import { externalUrl, inputGate, resolveAsset } from "./urls.ts";

const window = { url: "app://scrubjay/index.html#window", isMainFrame: true };
const clicked = { ...window, spendInput: () => true };
const memory = { id: "mem_000000000001", version: 1 };

const describeApply = {
	"connect.applyInstructions": async () => ({
		message: "Add?",
		detail: "d",
		action: "Add",
	}),
};

function bridge(handlers: Handlers, approve = true) {
	const asked: string[] = [];
	const call = createBridge({
		handlers,
		describe: describeApply,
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
		{ url: "app://scrubjay.evil/", isMainFrame: true },
		{ url: "file:///tmp/index.html", isMainFrame: true },
		{ url: window.url, isMainFrame: false },
	])
		expect((await call(sender, "auth.state", {})).ok).toBe(false);
	// An array would pass a lookup by name, and dodge the confirmation list.
	for (const name of ["shell.open", "toString", "__proto__", 7, ["auth.state"]])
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
	// With a real input, so each handler does run.
	for (const name of ["auth.state", "auth.signIn"])
		expect(await call(clicked, name, {})).toEqual({
			ok: false,
			error: "Something went wrong.",
		});
	expect(await call(clicked, "auth.cancel", {})).toEqual({
		ok: false,
		error: "Sign-in was cancelled.",
	});
});

test("a window can't do a confirmed call on its own", async () => {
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
	await declined.call(clicked, "connect.applyInstructions", {
		target: "codex",
	});
	expect(declined.asked).toHaveLength(1);
	const accepted = bridge(handlers);
	// With nothing that names what is at stake, the call is refused unasked.
	await accepted.call(clicked, "memories.forget", memory);
	await accepted.call(clicked, "connect.approve", { requestId: "a" });
	// Nor is there a general question to fall back on if the wiring is missing.
	const unwired = createBridge({
		handlers,
		describe: {},
		confirm: async () => true,
	});
	await unwired(clicked, "connect.applyInstructions", { target: "codex" });
	await accepted.call(clicked, ["memories.forget"] as never, memory);
	expect(accepted.asked).toEqual([]);
	expect(ran).toBe(0);
});

// The menu bar panel and the search shortcut are gone, and so are their ways in.
test("what only the panel and the shortcut used is refused", async () => {
	let ran = 0;
	const handler = async () => {
		ran++;
		return {} as never;
	};
	const { call } = bridge({
		"app.openWindow": handler,
		"settings.save": handler,
	} as Handlers);
	expect((await call(clicked, "app.openWindow", {})).ok).toBe(false);
	const shortcut = { openAtLogin: true, searchShortcut: "Command+Shift+J" };
	expect((await call(clicked, "settings.save", shortcut)).ok).toBe(false);
	expect(ran).toBe(0);
});

test("starting, stopping or ending a sign-in needs a real input", async () => {
	let ran = 0;
	const signedOut = async () => {
		ran++;
		return { signedIn: false, email: null };
	};
	const { call } = bridge({
		"auth.signIn": signedOut,
		"auth.cancel": async () => {
			ran++;
			return {};
		},
		"auth.signOut": async () => {
			ran++;
			return {};
		},
	});
	const calls = ["auth.signIn", "auth.cancel", "auth.signOut"];
	for (const name of calls) {
		for (const spendInput of [undefined, () => false])
			expect((await call({ ...window, spendInput }, name, {})).ok).toBe(false);
	}
	expect(ran).toBe(0);
	// A button pressed with Space fires on release, so Space counts for these.
	const spaces: unknown[] = [];
	const keyboard = {
		...window,
		spendInput: (space?: boolean) => {
			spaces.push(space);
			return true;
		},
	};
	for (const name of calls)
		expect((await call(keyboard, name, {})).ok).toBe(true);
	expect(spaces).toEqual([true, true, true]);
});

test("saving settings and every question need a real input", async () => {
	const run = async () => ({ openAtLogin: false });
	const asked: string[] = [];
	const call = createBridge({
		handlers: {
			"settings.save": run,
			"connect.applyInstructions": async () => ({}),
		},
		describe: describeApply,
		confirm: async (question) => {
			asked.push(question.message);
			return true;
		},
	});
	const spent: unknown[] = [];
	const from = (yes: boolean) => ({
		...window,
		spendInput: (space?: boolean) => {
			spent.push(space);
			return yes;
		},
	});
	const save = { openAtLogin: false };
	for (const sender of [window, from(false)]) {
		expect((await call(sender, "settings.save", save)).ok).toBe(false);
		expect(
			(await call(sender, "connect.applyInstructions", { target: "codex" })).ok,
		).toBe(false);
	}
	expect(asked).toEqual([]);
	spent.length = 0;
	expect((await call(from(true), "settings.save", save)).ok).toBe(true);
	await call(from(true), "connect.applyInstructions", { target: "codex" });
	expect(asked).toEqual(["Add?"]);
	// Space flips a switch, and counts for nothing else.
	expect(spent).toEqual([true, false]);
});

test("Space counts only where it is asked for, on release", () => {
	const gate = inputGate(() => 0);
	gate.saw({ type: "keyUp", key: " " });
	expect(gate.spend()).toBe(false);
	expect([gate.spend(true), gate.spend(true)]).toEqual([true, false]);
	gate.saw({ type: "keyDown", key: " " });
	expect(gate.spend(true)).toBe(false);
});

test("only one question is open at a time", async () => {
	let asked = 0;
	const answers: ((yes: boolean) => void)[] = [];
	const call = createBridge({
		handlers: { "connect.applyInstructions": async () => ({}) },
		describe: describeApply,
		confirm: () => {
			asked++;
			return new Promise<boolean>((answer) => answers.push(answer));
		},
	});
	const input = { target: "codex" };
	const calls = Array.from({ length: 20 }, () =>
		call(clicked, "connect.applyInstructions", input),
	);
	await Bun.sleep(0);
	expect(asked).toBe(1);
	answers[0]?.(true);
	const replies = await Promise.all(calls);
	expect(replies.filter((reply) => reply.ok)).toHaveLength(1);
});

test("only the second button of a native question means yes", async () => {
	const question = { message: "m", detail: "d", action: "Add" };
	for (const response of [0, 1]) {
		const yes = await ask(async (options) => {
			expect(options).toMatchObject({
				buttons: ["Cancel", "Add"],
				defaultId: 0,
				cancelId: 0,
			});
			return { response };
		}, question);
		expect(yes).toBe(response === 1);
	}
});

test("a subframe is not the main frame", () => {
	const mainFrame = { url: window.url };
	const frame = { url: window.url };
	expect(senderOf({ senderFrame: mainFrame, sender: { mainFrame } })).toEqual(
		window,
	);
	expect(senderOf({ senderFrame: frame, sender: { mainFrame } })).toEqual({
		url: window.url,
		isMainFrame: false,
	});
});

test("one released click or fresh Enter opens one link, for a second", () => {
	let now = 0;
	const gate = inputGate(() => now);
	expect(gate.spend()).toBe(false);
	for (const input of [
		{ type: "mouseMove" },
		{ type: "keyDown", key: "a" },
		{ type: "mouseWheel" },
		{ type: "mouseDown" },
		// A held key, however Electron spells the flag.
		{ type: "keyDown", key: "Enter", modifiers: ["isautorepeat"] },
		{ type: "rawKeyDown", key: "Enter", modifiers: ["isAutoRepeat"] },
	])
		gate.saw(input);
	expect(gate.spend()).toBe(false);
	gate.saw({ type: "mouseUp" });
	expect([gate.spend(), gate.spend()]).toEqual([true, false]);
	gate.saw({ type: "rawKeyDown", key: "Enter" });
	now = 1001;
	expect(gate.spend()).toBe(false);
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
	// One click mustn't carry a large amount of data out.
	const longest = `https://example.com/${"a".repeat(2028)}`;
	expect(externalUrl(longest)).toBe(longest);
	expect(externalUrl(`${longest}a`)).toBeNull();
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
