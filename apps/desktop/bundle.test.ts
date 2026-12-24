import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { listPackage } from "@electron/asar";
import { config, pack } from "./bundle.ts";

test("only the built files, the tray icons and package.json are packed", async () => {
	const dir = await mkdtemp(join(tmpdir(), "scrubjay-bundle-"));
	const project = join(dir, "project");
	const files = [
		"out/main/index.js",
		"out/main/chunks/open.js",
		"out/preload/index.cjs",
		"out/renderer/index.html",
		"out/renderer/assets/index.css",
		"resources/trayTemplate.png",
		"resources/trayTemplate@2x.png",
		// None of these may go in.
		".env",
		"out/.env",
		"out/main/index.js.map",
		"out/main/index.ts",
		"out/main/fixtures/session.jsonl",
		"out/renderer/.DS_Store",
		"resources/notes.txt",
		"src/main/index.ts",
		"node_modules/zod/index.js",
	];
	for (const file of files) {
		await mkdir(dirname(join(project, file)), { recursive: true });
		await writeFile(join(project, file), "x");
	}
	await writeFile(
		join(project, "package.json"),
		JSON.stringify({
			name: "n",
			productName: "P",
			version: "1.0.0",
			main: "m",
		}),
	);
	const asar = join(dir, "app.asar");
	await pack(project, asar);
	const listed = listPackage(asar, { isPack: false }).filter((path) =>
		/\.[^/]+$/.test(path),
	);
	expect(listed.sort()).toEqual(
		[...files.slice(0, 7), "package.json"].map((file) => `/${file}`).sort(),
	);
	await rm(dir, { recursive: true, force: true });
});

test.each([
	[undefined, "sb_publishable_x"],
	["https://project.example", undefined],
	["http://project.example", "sb_publishable_x"],
	["https://project.example", "sb_secret_x"],
])("no bundle without a usable server: %s %s", (url, key) => {
	expect(() =>
		config({ MAIN_VITE_SUPABASE_URL: url, MAIN_VITE_SUPABASE_KEY: key }),
	).toThrow("MAIN_VITE_SUPABASE_URL");
});

test("a bundle is made with a usable server", () => {
	expect(() =>
		config({
			MAIN_VITE_SUPABASE_URL: "https://project.example",
			MAIN_VITE_SUPABASE_KEY: "sb_publishable_x",
		}),
	).not.toThrow();
});
