import { readFileSync, renameSync } from "node:fs";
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

// What macOS does with these in every app: redo, paste as text and screenshots.
const RESERVED = new Set([
	"command+shift+z",
	"alt+command+shift+v",
	...["3", "4", "5", "6"].map((key) => `command+shift+${key}`),
	...["3", "4", "6"].map((key) => `command+control+shift+${key}`),
]);
// Electron takes the shifted character for the same physical key.
const SHIFTED: Record<string, string> = {
	"#": "3",
	$: "4",
	"%": "5",
	"^": "6",
};

/**
 * Why a shortcut can't be ours, or null. A global shortcut takes keys from
 * every app, so it needs Command or Control and at least one more modifier:
 * never Space or Command+V.
 */
function refusal(shortcut: string): string | null {
	const parts = shortcut.toLowerCase().split("+");
	const last = parts.pop() ?? "";
	const key = Object.hasOwn(SHIFTED, last) ? SHIFTED[last] : last;
	const held = new Set(
		parts.map((part) =>
			Object.hasOwn(MODIFIERS, part) ? MODIFIERS[part] : undefined,
		),
	);
	if (
		!key ||
		Object.hasOwn(MODIFIERS, key) ||
		held.has(undefined) ||
		!(held.has("command") || held.has("control")) ||
		held.size < 2
	)
		return "Use Command or Control with at least one more modifier.";
	return RESERVED.has([...[...held].sort(), key].join("+"))
		? "macOS already uses that shortcut."
		: null;
}

/** Keeps every field that is valid, so one bad field doesn't reset the rest. */
function load(file: string): Settings {
	const settings: Settings = { openAtLogin: false, searchShortcut: null };
	const { shape } = desktopContract["settings.save"].input;
	try {
		const saved = JSON.parse(readFileSync(file, "utf8"));
		if (!saved || typeof saved !== "object" || Array.isArray(saved))
			throw new Error("Not settings.");
		const openAtLogin = shape.openAtLogin.safeParse(saved.openAtLogin);
		if (openAtLogin.success) settings.openAtLogin = openAtLogin.data;
		const shortcut = shape.searchShortcut.safeParse(saved.searchShortcut);
		if (shortcut.success && shortcut.data && !refusal(shortcut.data))
			settings.searchShortcut = shortcut.data;
	} catch (error) {
		// A first run has no file. Anything else is kept before it's replaced.
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			renameSync(file, `${file}.damaged`);
			console.error("settings.json was damaged; kept as settings.json.damaged");
		}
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
		const refused =
			next.searchShortcut === null ? null : refusal(next.searchShortcut);
		if (refused) throw new UserError(refused);
		await write(next);
		// A shortcut that was already busy mustn't block the login switch.
		const onlyLogin =
			next.searchShortcut === current.searchShortcut &&
			next.openAtLogin !== current.openAtLogin;
		if (!hold(next.searchShortcut) && !onlyLogin) {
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
