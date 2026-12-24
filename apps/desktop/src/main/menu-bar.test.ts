import { afterEach, expect, spyOn, test } from "bun:test";
import {
	chmod,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type DesktopCall, sourceKind } from "@scrubjay/core";
import { createBridge, type Handlers } from "./bridge.ts";
import { setPaused } from "./pause.ts";
import { createSettings } from "./settings.ts";

const SHORTCUT = "Command+Shift+J";
const off = { openAtLogin: false, searchShortcut: null };
const folders: string[] = [];
const nothing = {
	register: () => true,
	unregister: () => {},
	openAtLogin: () => {},
};
afterEach(async () => {
	for (const folder of folders.splice(0))
		await rm(folder, { recursive: true, force: true });
});

/** The settings over a real file, with a stand-in for what macOS holds. */
async function settingsOver(saved?: string, busy = false) {
	const file = join(
		await mkdtemp(join(tmpdir(), "scrubjay-settings-")),
		"settings.json",
	);
	folders.push(dirname(file));
	if (saved !== undefined) await writeFile(file, saved);
	const os = {
		busy,
		held: new Set<string>(),
		openAtLogin: false,
		log: [] as string[],
	};
	const settings = createSettings(file, {
		register: (shortcut) => {
			os.log.push(shortcut);
			if (os.busy) return false;
			os.held.add(shortcut);
			return true;
		},
		unregister: (shortcut) => void os.held.delete(shortcut),
		openAtLogin: (value) => {
			os.openAtLogin = value;
		},
	});
	const stored = async () => JSON.parse(await readFile(file, "utf8"));
	return { file, os, settings, stored };
}

test("a shortcut needs Command or Control and one more modifier", async () => {
	const { os, settings } = await settingsOver();
	for (const searchShortcut of [
		"Space",
		"F19",
		"Command+V",
		"Control+C",
		"Shift+Alt+J",
		"Command+Command+V",
		"Command+CommandOrControl+V",
		"Command+Shift",
		"Command+Shift+",
		"",
		// Words every JavaScript object answers to aren't modifiers.
		"Command+constructor+V",
		"Command+toString+F19",
		"Command+__proto__+V",
	])
		await expect(
			settings.save({ openAtLogin: false, searchShortcut }),
		).rejects.toThrow("Command or Control");
	expect(os.log).toEqual([]);
	for (const searchShortcut of [SHORTCUT, "Ctrl+Alt+Space", "Cmd+Ctrl+K"])
		await settings.save({ openAtLogin: false, searchShortcut });
	expect([...os.held]).toEqual(["Cmd+Ctrl+K"]);
});

test("a shortcut macOS uses for editing or screenshots is refused", async () => {
	const { os, settings } = await settingsOver();
	for (const searchShortcut of [
		"Command+Shift+Z",
		"Cmd+Shift+3",
		"CommandOrControl+Shift+4",
		"Shift+Command+5",
		"Command+Shift+#",
		"Command+Control+Shift+4",
		"Command+Option+Shift+V",
		// Electron ignores spaces, so they can't hide a blocked key.
		"Command+Shift+ 3",
		"Command + Shift + Z",
		// Log out, lock the screen and force quit.
		"Command+Shift+Q",
		"Command+Control+Q",
		"Command+Option+Escape",
		"Cmd+Alt+Esc",
	])
		await expect(
			settings.save({ openAtLogin: false, searchShortcut }),
		).rejects.toThrow("macOS already uses");
	expect(os.log).toEqual([]);
});

test("launch applies what was saved, and nothing unsafe", async () => {
	const saved = { openAtLogin: true, searchShortcut: SHORTCUT };
	const good = await settingsOver(JSON.stringify(saved));
	expect([...good.os.held]).toEqual([SHORTCUT]);
	expect(good.os.openAtLogin).toBe(true);
	for (const searchShortcut of [
		"Command+V",
		"Command+constructor+V",
		"Command+Shift+Z",
	]) {
		const bad = await settingsOver(
			JSON.stringify({ openAtLogin: false, searchShortcut }),
		);
		expect(bad.os.log).toEqual([]);
		expect(bad.settings.get()).toEqual(off);
	}
});

test("only the owner can read the settings file", async () => {
	const { file, settings } = await settingsOver();
	await settings.save(off);
	expect((await stat(file)).mode & 0o777).toBe(0o600);
});

test("a damaged settings file is kept, and its content isn't logged", async () => {
	const log = spyOn(console, "error").mockImplementation(() => {});
	for (const damaged of ['{"searchShortcut": "Comm', "", "null", "7", "[]"]) {
		log.mockClear();
		const { file, settings } = await settingsOver(damaged);
		expect(settings.get()).toEqual(off);
		await settings.save(off);
		expect(await readFile(`${file}.damaged`, "utf8")).toBe(damaged);
		expect(log.mock.calls).toHaveLength(1);
		expect(String(log.mock.calls[0])).not.toContain("Comm");
	}
	log.mockClear();
	await settingsOver();
	expect(log.mock.calls).toHaveLength(0);
	log.mockRestore();
});

test("an earlier kept copy is never overwritten", async () => {
	const log = spyOn(console, "error").mockImplementation(() => {});
	const { file } = await settingsOver();
	await writeFile(`${file}.damaged`, "first");
	await writeFile(file, "second");
	createSettings(file, nothing);
	expect(await readFile(`${file}.damaged`, "utf8")).toBe("first");
	const kept = await readdir(dirname(file));
	const contents = await Promise.all(
		kept.map((name) => readFile(join(dirname(file), name), "utf8")),
	);
	expect(contents.sort()).toEqual(["first", "second"]);
	log.mockRestore();
});

test("a damaged file that can't be moved still lets the app start", async () => {
	const log = spyOn(console, "error").mockImplementation(() => {});
	const { file } = await settingsOver("{");
	await writeFile(file, "{");
	await chmod(dirname(file), 0o500);
	try {
		expect(createSettings(file, nothing).get()).toEqual(off);
	} finally {
		await chmod(dirname(file), 0o700);
		log.mockRestore();
	}
});

test("a busy shortcut doesn't stop the login setting changing", async () => {
	const { os, settings, stored } = await settingsOver(
		JSON.stringify({ openAtLogin: false, searchShortcut: SHORTCUT }),
		true,
	);
	const next = { openAtLogin: true, searchShortcut: SHORTCUT };
	await settings.save(next);
	expect(await stored()).toEqual(next);
	expect(os.openAtLogin).toBe(true);
});

test("a shortcut macOS refused is tried again on save, and reported", async () => {
	const saved = { openAtLogin: false, searchShortcut: SHORTCUT };
	// Taken by another app when Scrubjay launches.
	const { os, settings, stored } = await settingsOver(
		JSON.stringify(saved),
		true,
	);
	os.log = [];
	await expect(settings.save(saved)).rejects.toThrow("can't be used");
	expect(os.log).toContain(SHORTCUT);
	os.busy = false;
	await settings.save(saved);
	expect([...os.held]).toEqual([SHORTCUT]);

	os.busy = true;
	await expect(
		settings.save({ openAtLogin: true, searchShortcut: "Command+Alt+K" }),
	).rejects.toThrow("can't be used");
	expect(settings.get()).toEqual(saved);
	expect(await stored()).toEqual(saved);
	expect(os.openAtLogin).toBe(false);
});

test("a write that fails applies nothing", async () => {
	const { file, os, settings } = await settingsOver();
	await mkdir(join(file, "in-the-way"), { recursive: true });
	await expect(
		settings.save({ openAtLogin: true, searchShortcut: SHORTCUT }),
	).rejects.toThrow();
	expect(settings.get()).toEqual(off);
	expect([os.openAtLogin, os.held.size]).toEqual([false, 0]);
});

test("a refused save can't roll back over a later one", async () => {
	const { os, settings, stored } = await settingsOver();
	os.busy = true;
	const refused = settings.save({
		openAtLogin: false,
		searchShortcut: SHORTCUT,
	});
	const later = { openAtLogin: true, searchShortcut: null };
	const saved = settings.save(later);
	await expect(refused).rejects.toThrow("can't be used");
	await saved;
	expect(await stored()).toEqual(later);
	expect(settings.get()).toEqual(later);
});

test("a field that can't be read doesn't reset the others", async () => {
	const kept = await settingsOver(
		JSON.stringify({ openAtLogin: true, searchShortcut: 7, newer: 1 }),
	);
	expect(kept.settings.get()).toEqual({
		openAtLogin: true,
		searchShortcut: null,
	});
	const other = await settingsOver(
		JSON.stringify({ openAtLogin: "yes", searchShortcut: SHORTCUT }),
	);
	expect(other.settings.get()).toEqual({
		openAtLogin: false,
		searchShortcut: SHORTCUT,
	});
});

test("the Pause tick shows what is really paused", async () => {
	const paused = new Set<string>();
	let failOn: string | null = null;
	let canList = true;
	const handlers: Handlers = {
		"sources.pause": async (input) => {
			if (input.kind === failOn) throw new Error("no");
			if (input.paused) paused.add(input.kind);
			else paused.delete(input.kind);
			return {};
		},
	};
	const list: Handlers["sources.list"] = async () => ({
		sources: sourceKind.options.map((kind) => ({
			kind,
			paused: paused.has(kind),
			lastSyncedAt: "2026-03-01T09:00:00Z",
			lastError: null,
		})),
	});
	const bridge = createBridge({
		handlers: {
			...handlers,
			"sources.list": async (input) => {
				if (!canList) throw new Error("no");
				return list(input);
			},
		},
		describe: {},
		confirm: async () => true,
	});
	const call = (name: DesktopCall, input: unknown) =>
		bridge(
			{ url: "app://scrubjay/", isMainFrame: true, spendInput: () => true },
			name,
			input,
		);

	for (canList of [true, false]) {
		failOn = null;
		expect((await setPaused(call, true)).checked).toBe(true);
		failOn = "claude";
		// Unpausing stops halfway: not everything is paused any more. Without a
		// list it does not start.
		expect(await setPaused(call, false)).toEqual({
			checked: !canList,
			error: "Something went wrong.",
		});
		paused.clear();
		expect((await setPaused(call, true)).checked).toBe(false);
		// A failure with everything already paused: only a list can tell.
		for (const kind of sourceKind.options) paused.add(kind);
		expect((await setPaused(call, true)).checked).toBe(canList);
	}
});

// The menu's Pause is one tick for all, so unticking must not turn on a new one.
test("resuming turns on only what has synced before", async () => {
	const asked: unknown[] = [];
	const source = (kind: "codex" | "pocket", lastSyncedAt: string | null) => ({
		kind,
		paused: true,
		lastSyncedAt,
		lastError: null,
	});
	await setPaused(async (name, input) => {
		if (name === "sources.pause") asked.push(input);
		const sources = [
			source("codex", "2026-03-01T09:00:00Z"),
			source("pocket", null),
		];
		return { ok: true, value: { sources } };
	}, false);
	expect(asked).toEqual([{ kind: "codex", paused: false }]);
});

test("resuming without a list turns nothing on", async () => {
	const asked: string[] = [];
	const result = await setPaused(async (name) => {
		asked.push(name);
		return { ok: false, error: "no list" };
	}, false);
	expect(result).toEqual({ checked: true, error: "no list" });
	expect(asked).toEqual(["sources.list"]);
});

test("one pause that fails doesn't leave the other sources on", async () => {
	const asked: unknown[] = [];
	const result = await setPaused(async (name, input) => {
		if (name !== "sources.pause") return { ok: false, error: "no list" };
		asked.push(input);
		return { ok: false, error: `failed ${asked.length}` };
	}, true);
	expect(asked).toEqual(
		sourceKind.options.map((kind) => ({ kind, paused: true })),
	);
	expect(result).toEqual({ checked: false, error: "failed 1" });
});

test("resuming when nothing has synced yet says why nothing happens", async () => {
	const result = await setPaused(
		async () => ({ ok: true, value: { sources: [] } }),
		false,
	);
	expect(result.error).toContain("Turn a source on");
});
