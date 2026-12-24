import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DesktopCall, sourceKind } from "@scrubjay/core";
import { createBridge, type Handlers } from "./bridge.ts";
import { setPaused } from "./pause.ts";
import { createSettings } from "./settings.ts";

const SHORTCUT = "Command+Shift+J";
const off = { openAtLogin: false, searchShortcut: null };

/** The settings over a real file, with a stand-in for what macOS holds. */
async function settingsOver(saved?: string, busy = false) {
	const file = join(
		await mkdtemp(join(tmpdir(), "scrubjay-settings-")),
		"settings.json",
	);
	if (saved) await writeFile(file, saved);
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
	])
		await expect(
			settings.save({ openAtLogin: false, searchShortcut }),
		).rejects.toThrow("Command or Control");
	expect(os.log).toEqual([]);
	for (const searchShortcut of [SHORTCUT, "Ctrl+Alt+Space", "Cmd+Ctrl+K"])
		await settings.save({ openAtLogin: false, searchShortcut });
	expect([...os.held]).toEqual(["Cmd+Ctrl+K"]);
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
			lastSyncedAt: null,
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
		bridge({ url: "app://scrubjay/", isMainFrame: true }, name, input);

	for (canList of [true, false]) {
		failOn = null;
		expect((await setPaused(call, true)).checked).toBe(true);
		failOn = "claude";
		// Unpausing stops halfway: not everything is paused any more.
		expect(await setPaused(call, false)).toEqual({
			checked: false,
			error: "Something went wrong.",
		});
		paused.clear();
		expect((await setPaused(call, true)).checked).toBe(false);
		// A failure with everything already paused: only a list can tell.
		for (const kind of sourceKind.options) paused.add(kind);
		expect((await setPaused(call, true)).checked).toBe(canList);
	}
});
