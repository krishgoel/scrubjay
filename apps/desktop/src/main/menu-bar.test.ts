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
import { createSettings } from "./settings.ts";

const off = { openAtLogin: false };
const folders: string[] = [];
const nothing = () => {};
afterEach(async () => {
	for (const folder of folders.splice(0))
		await rm(folder, { recursive: true, force: true });
});

/** The settings over a real file, with a stand-in for what macOS holds. */
async function settingsOver(saved?: string) {
	const file = join(
		await mkdtemp(join(tmpdir(), "scrubjay-settings-")),
		"settings.json",
	);
	folders.push(dirname(file));
	if (saved !== undefined) await writeFile(file, saved);
	const os = { openAtLogin: false };
	const settings = createSettings(file, (value) => {
		os.openAtLogin = value;
	});
	const stored = async () => JSON.parse(await readFile(file, "utf8"));
	return { file, os, settings, stored };
}

test("a file saved with a search shortcut keeps Open at login", async () => {
	const { os, settings, stored } = await settingsOver(
		JSON.stringify({ openAtLogin: true, searchShortcut: "Command+Shift+J" }),
	);
	expect(settings.get()).toEqual({ openAtLogin: true });
	expect(os.openAtLogin).toBe(true);
	await settings.save({ openAtLogin: true });
	expect(await stored()).toEqual({ openAtLogin: true });
});

test("only the owner can read the settings file", async () => {
	const { file, settings } = await settingsOver();
	await settings.save(off);
	expect((await stat(file)).mode & 0o777).toBe(0o600);
});
test("a damaged settings file is kept, and its content isn't logged", async () => {
	const log = spyOn(console, "error").mockImplementation(() => {});
	for (const damaged of ['{"openAtLogin": Comm', "", "null", "7", "[]"]) {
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
test("a write that fails applies nothing", async () => {
	const { file, os, settings } = await settingsOver();
	await mkdir(join(file, "in-the-way"), { recursive: true });
	await expect(settings.save({ openAtLogin: true })).rejects.toThrow();
	expect(settings.get()).toEqual(off);
	expect(os.openAtLogin).toBe(false);
});

test("a field that can't be read is left at its default", async () => {
	const { settings } = await settingsOver('{"openAtLogin": "yes", "newer": 1}');
	expect(settings.get()).toEqual(off);
});
