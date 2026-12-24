import { readFileSync } from "node:fs";
import { type DesktopInput, desktopContract } from "@scrubjay/core";
import { app, globalShortcut } from "electron";
import { UserError } from "./bridge.ts";
import { writePrivate } from "./files.ts";

type Settings = DesktopInput<"settings.save">;

export function createSettings(file: string, openSearch: () => void) {
	let current: Settings = { openAtLogin: false, searchShortcut: null };
	try {
		current = desktopContract["settings.save"].input.parse(
			JSON.parse(readFileSync(file, "utf8")),
		);
	} catch {
		// First run, or a file we can't read: start from the defaults.
	}

	function register(shortcut: string | null): boolean {
		if (!shortcut) return true;
		try {
			return globalShortcut.register(shortcut, openSearch);
		} catch {
			return false;
		}
	}

	// An unpackaged app would register Electron itself as the login item.
	function startAtLogin(openAtLogin: boolean) {
		if (app.isPackaged) app.setLoginItemSettings({ openAtLogin });
	}

	register(current.searchShortcut);
	startAtLogin(current.openAtLogin);

	return {
		get: () => current,
		async save(next: Settings) {
			if (next.searchShortcut !== current.searchShortcut) {
				globalShortcut.unregisterAll();
				if (!register(next.searchShortcut)) {
					register(current.searchShortcut);
					throw new UserError("That shortcut can't be used.");
				}
			}
			startAtLogin(next.openAtLogin);
			current = next;
			await writePrivate(file, JSON.stringify(next));
			return next;
		},
	};
}
