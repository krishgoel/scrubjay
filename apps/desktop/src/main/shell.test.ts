// The tray menu, over a stand-in for the parts of Electron it touches.
import { expect, mock, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { Reply } from "./bridge.ts";

type Item = {
	label?: string;
	type?: string;
	role?: string;
	enabled?: boolean;
	accelerator?: string;
	click?: () => void;
};
const tray = new EventEmitter();
const shown: Item[][] = [];

mock.module("electron", () => ({
	Menu: { buildFromTemplate: (items: Item[]) => items },
	nativeImage: { createFromPath: () => ({}) },
	Tray: class {
		setToolTip = () => {};
		on = tray.on.bind(tray);
		popUpContextMenu = (menu: Item[]) => shown.push(menu);
	},
}));
const { appMenu, createTray } = await import("./tray.ts");

const source = (more: object = {}) => ({
	kind: "codex",
	paused: false,
	lastSyncedAt: "2026-03-01T12:00:00Z",
	lastError: null,
	...more,
});

let sources: object[] = [source()];
let stuck = false;
const opened: (string | undefined)[] = [];
createTray(
	{ open: async (view?: string) => void opened.push(view) },
	async (): Promise<Reply> => {
		if (stuck) return new Promise<never>(() => {});
		return { ok: true, value: { sources } };
	},
);

async function menu(event = "click") {
	tray.emit(event);
	await Bun.sleep(350);
	const [items, ...more] = shown.splice(0);
	expect(more).toEqual([]);
	return items as Item[];
}
test("either click opens the one menu", async () => {
	for (const event of ["click", "right-click"]) {
		const items = await menu(event);
		expect(items.map((item) => item.label ?? item.type)).toEqual([
			"Open Scrubjay",
			"Search…",
			"New Note",
			"separator",
			"Settings…",
			"separator",
			"Quit Scrubjay",
		]);
		expect(items.at(-1)).toMatchObject({
			role: "quit",
			accelerator: "Command+Q",
		});
	}
});

test("each item opens its place", async () => {
	const items = await menu();
	for (const label of ["Open Scrubjay", "Search…", "New Note", "Settings…"])
		items.find((item) => item.label === label)?.click?.();
	expect(opened.splice(0)).toEqual([
		undefined,
		"search",
		"new-note",
		"settings",
	]);
});

test("a source that needs the owner is on top, and opens Settings", async () => {
	sources = [
		source({ kind: "pocket" }),
		source({ lastError: "Files with something not saved: 2. Trying again." }),
	];
	const [line, rule, next] = await menu();
	expect(line?.label).toBe("Codex: Files with something not saved: 2.");
	expect([rule?.type, next?.label]).toEqual(["separator", "Open Scrubjay"]);
	line?.click?.();
	expect(opened.splice(0)).toEqual(["settings"]);
});

test("a source that is off, or one that is fine, adds no line", async () => {
	for (const list of [[], [source({ paused: true, lastError: "old" })]]) {
		sources = list;
		expect((await menu())[0]?.label).toBe("Open Scrubjay");
	}
});

test("the menu still opens, with Quit, if nothing answers", async () => {
	stuck = true;
	const items = await menu();
	expect(items[0]?.label).toBe("Open Scrubjay");
	expect(items.at(-1)?.label).toBe("Quit Scrubjay");
	stuck = false;
});

// A tray menu's ⌘, works only while it is open; the window needs its own.
test("the app's own menu has Settings on ⌘, too", () => {
	const items = appMenu({ open: async (view) => void opened.push(view) });
	const settings = items.find((item) => item.label === "Settings…");
	expect(settings?.accelerator).toBe("Command+,");
	const click = settings?.click as (() => void) | undefined;
	click?.();
	expect(opened.splice(0)).toEqual(["settings"]);
});
