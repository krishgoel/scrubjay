import { existsSync, readFileSync, renameSync } from "node:fs";
import { type DesktopInput, desktopContract } from "@scrubjay/core";
import { writePrivate } from "./files.ts";

type Settings = DesktopInput<"settings.save">;

/** Moves a file that can't be read aside, never over an earlier one. */
function keep(file: string) {
	const aside = `${file}.damaged`;
	try {
		renameSync(file, existsSync(aside) ? `${aside}-${Date.now()}` : aside);
		console.error("settings.json was damaged; kept beside it");
	} catch {
		// The app still starts, with the defaults.
		console.error("settings.json was damaged and couldn't be moved");
	}
}

/** Keeps what is valid. A field an earlier version saved is left behind. */
function load(file: string): Settings {
	const settings: Settings = { openAtLogin: false };
	const { shape } = desktopContract["settings.save"].input;
	try {
		const saved = JSON.parse(readFileSync(file, "utf8"));
		if (!saved || typeof saved !== "object" || Array.isArray(saved))
			throw new Error("Not settings.");
		const openAtLogin = shape.openAtLogin.safeParse(saved.openAtLogin);
		if (openAtLogin.success) settings.openAtLogin = openAtLogin.data;
	} catch (error) {
		// A first run has no file. Anything else is kept before it's replaced.
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") keep(file);
	}
	return settings;
}

export function createSettings(
	file: string,
	openAtLogin: (value: boolean) => void,
) {
	let current = load(file);
	let queue: Promise<unknown> = Promise.resolve();
	openAtLogin(current.openAtLogin);

	/** Written first, then applied, so what runs is never ahead of the file. */
	async function apply(next: Settings) {
		await writePrivate(file, JSON.stringify(next));
		openAtLogin(next.openAtLogin);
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
