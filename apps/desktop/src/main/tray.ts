import { join } from "node:path";
import {
	type DesktopCall,
	type DesktopOutput,
	SOURCE_NAMES,
} from "@scrubjay/core";
import {
	Menu,
	type MenuItemConstructorOptions,
	nativeImage,
	Tray,
} from "electron";
import type { Reply } from "./bridge.ts";

type Call = (name: DesktopCall, input: unknown) => Promise<Reply>;

/**
 * What is wrong with the first source that is on and has trouble, or nothing.
 * The app writes these errors itself, with counts and never anything from a file.
 */
async function trouble(call: Call) {
	const reply = await call("sources.list", {});
	if (!reply.ok) return null;
	const { sources } = reply.value as DesktopOutput<"sources.list">;
	const source = sources.find((s) => !s.paused && s.lastError);
	if (!source) return null;
	const [first] = (source.lastError as string).split(/(?<=\.) /);
	return `${SOURCE_NAMES[source.kind]}: ${first}`;
}

/** The app's own menu, so ⌘, also works while a window has the keys. */
export const appMenu = (windows: {
	open: (view?: string) => unknown;
}): MenuItemConstructorOptions[] => [
	{ role: "about" },
	{ type: "separator" },
	{
		label: "Settings…",
		accelerator: "Command+,",
		click: () => void windows.open("settings"),
	},
	{ type: "separator" },
	{ role: "services" },
	{ type: "separator" },
	{ role: "hide" },
	{ role: "hideOthers" },
	{ role: "unhide" },
	{ type: "separator" },
	{ role: "quit" },
];

export function createTray(
	windows: { open: (view?: string) => unknown },
	call: Call,
) {
	const icon = nativeImage.createFromPath(
		join(import.meta.dirname, "../../resources/trayTemplate.png"),
	);
	const tray = new Tray(icon);
	tray.setToolTip("Scrubjay");

	const item = (label: string, view?: string) => ({
		label,
		click: () => void windows.open(view),
	});
	/** Built each time, since a native menu's labels can't change. */
	const menu = (wrong: string | null) =>
		Menu.buildFromTemplate([
			...(wrong
				? [item(wrong, "settings"), { type: "separator" as const }]
				: []),
			item("Open Scrubjay"),
			item("Search…", "search"),
			item("New Note", "new-note"),
			{ type: "separator" },
			{ ...item("Settings…", "settings"), accelerator: "Command+," },
			{ type: "separator" },
			{ role: "quit", label: "Quit Scrubjay", accelerator: "Command+Q" },
		]);

	let opening = false;
	async function popUp() {
		if (opening) return;
		opening = true;
		// The menu holds Quit, so it can't wait long on whoever answers.
		const late = new Promise<null>((done) => setTimeout(done, 200, null));
		const wrong = await Promise.race([trouble(call), late]).catch(() => null);
		opening = false;
		tray.popUpContextMenu(menu(wrong));
	}
	tray.on("click", popUp);
	tray.on("right-click", popUp);
	return tray;
}
