import { readFileSync } from "node:fs";
import { type DesktopInput, desktopContract } from "@scrubjay/core";
import { UserError } from "./bridge.ts";
import { writePrivate } from "./files.ts";

type Settings = DesktopInput<"settings.save">;

/** What macOS holds on our behalf. */
export type System = {
	register: (shortcut: string) => boolean;
	unregister: (shortcut: string) => void;
	openAtLogin: (openAtLogin: boolean) => void;
};

const MODIFIERS: Record<string, string> = {
	command: "command",
	cmd: "command",
	commandorcontrol: "command",
	cmdorctrl: "command",
	control: "control",
	ctrl: "control",
	alt: "alt",
	option: "alt",
	shift: "shift",
};

/**
 * A global shortcut takes keys from every app, so it needs Command or Control
 * and at least one more modifier: never Space or Command+V.
 */
function isSafeShortcut(shortcut: string): boolean {
	const parts = shortcut.toLowerCase().split("+");
	const key = parts.pop() ?? "";
	const held = new Set(parts.map((part) => MODIFIERS[part]));
	return (
		key !== "" &&
		!Object.hasOwn(MODIFIERS, key) &&
		!held.has(undefined) &&
		(held.has("command") || held.has("control")) &&
		held.size >= 2
	);
}

/** Keeps every field that is valid, so one bad field doesn't reset the rest. */
function load(file: string): Settings {
	const settings: Settings = { openAtLogin: false, searchShortcut: null };
	const { shape } = desktopContract["settings.save"].input;
	try {
		const saved = JSON.parse(readFileSync(file, "utf8"));
		const openAtLogin = shape.openAtLogin.safeParse(saved.openAtLogin);
		if (openAtLogin.success) settings.openAtLogin = openAtLogin.data;
		const shortcut = shape.searchShortcut.safeParse(saved.searchShortcut);
		if (shortcut.success && shortcut.data && isSafeShortcut(shortcut.data))
			settings.searchShortcut = shortcut.data;
	} catch {
		// First run, or not JSON: the defaults.
	}
	return settings;
}

export function createSettings(file: string, system: System) {
	let current = load(file);
	/** The shortcut macOS actually gave us, which can lag what is saved. */
	let registered: string | null = null;
	let queue: Promise<unknown> = Promise.resolve();

	function hold(shortcut: string | null): boolean {
		if (shortcut === registered) return true;
		if (registered) system.unregister(registered);
		registered = null;
		if (!shortcut) return true;
		try {
			if (!system.register(shortcut)) return false;
		} catch {
			return false;
		}
		registered = shortcut;
		return true;
	}

	hold(current.searchShortcut);
	system.openAtLogin(current.openAtLogin);

	const write = (settings: Settings) =>
		writePrivate(file, JSON.stringify(settings));

	/** Written first, then applied, so what runs is never ahead of the file. */
	async function apply(next: Settings) {
		if (next.searchShortcut !== null && !isSafeShortcut(next.searchShortcut))
			throw new UserError(
				"Use Command or Control with at least one more modifier.",
			);
		await write(next);
		if (!hold(next.searchShortcut)) {
			hold(current.searchShortcut);
			await write(current);
			throw new UserError("That shortcut can't be used.");
		}
		system.openAtLogin(next.openAtLogin);
		current = next;
		return next;
	}

	return {
		get: () => current,
		/** One save at a time, in the order asked. */
		save(next: Settings) {
			const saved = queue.then(() => apply(next));
			queue = saved.catch(() => {});
			return saved;
		},
	};
}
