import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { listPackage } from "@electron/asar";
import { config, pack, release } from "./bundle.ts";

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

/** A project folder that has been built, with `code` in its main process. */
async function built(code: string, env = "") {
	const project = await mkdtemp(join(tmpdir(), "scrubjay-public-"));
	await mkdir(join(project, "out/main"), { recursive: true });
	await mkdir(join(project, "resources"), { recursive: true });
	await writeFile(join(project, "out/main/index.js"), code);
	if (env) await writeFile(join(project, ".env"), env);
	return project;
}

/** `release` with the slow steps replaced by notes of what they were told. */
async function released(args: string[], project: string) {
	const steps: string[] = [];
	const done = release(args, project, {
		build: async (open) => void steps.push(`build ${open}`),
		bundle: async () => void steps.push("bundle"),
	});
	const failed = await done.then(
		() => "",
		(error: Error) => error.message,
	);
	await rm(project, { recursive: true, force: true });
	return { steps, failed };
}

const env =
	"MAIN_VITE_SUPABASE_URL=https://api.invented.example\nMAIN_VITE_SUPABASE_KEY=sb_publishable_your_key\n";

test.each([
	["const url = 'https://abcdefgh.supabase.co';", ""],
	// Put together here, or the secret scan takes it for a real one.
	[`const key = "${["sb", "publishable", "planted"].join("_")}";`, ""],
	// A domain of the owner's own, which only the .env file says is theirs.
	["const url = 'https://api.invented.example/x';", env],
])("a public app with a project in it isn't made: %s", async (code, file) => {
	const { steps, failed } = await released(
		["--public"],
		await built(code, file),
	);
	expect(failed).toContain("out/main/index.js");
	expect(steps).toEqual(["build true"]);
});

test("what the screens show as examples is fine in a public app", async () => {
	const code =
		'"https://your-project.supabase.co sb_publishable_your_key sb_publishable_"';
	expect(await released(["--public"], await built(code, env))).toEqual({
		steps: ["build true", "bundle"],
		failed: "",
	});
});

test("the normal command builds with the project in .env", async () => {
	expect(
		await released([], await built("https://api.invented.example", env)),
	).toEqual({ steps: ["build false", "bundle"], failed: "" });
});

test.each([
	["1", "NO_PROJECT_"],
	["", "MAIN_VITE_"],
])("the public build reads no project: %s", (flag, prefix) => {
	const read = Bun.spawnSync(
		[
			process.execPath,
			"-e",
			'console.log((await import("./electron.vite.config.ts")).default.main.envPrefix)',
		],
		{
			cwd: import.meta.dirname,
			env: { ...process.env, SCRUBJAY_PUBLIC: flag },
		},
	);
	expect(read.stdout.toString().trim()).toBe(prefix);
});
