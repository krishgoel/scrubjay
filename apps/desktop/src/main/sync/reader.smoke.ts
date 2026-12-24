// Needs a Mac: `bun run --filter @scrubjay/desktop smoke`.
import { expect, test } from "bun:test";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("the reader in real Electron", async () => {
	const dir = await mkdtemp(join(tmpdir(), "scrubjay-reader-"));
	const at = (name: string) => join(import.meta.dirname, name);
	const built = await Bun.build({
		entrypoints: ["testing/electron.ts", "testing/env.ts"].map(at),
		outdir: dir,
		naming: "[name].js",
		target: "node",
		external: ["electron"],
	});
	expect(built.success).toBe(true);
	await writeFile(join(dir, "package.json"), '{"type":"module"}');
	await copyFile(
		at(
			"../../../../../packages/sources/src/claude_code/fixtures/session.jsonl",
		),
		join(dir, "s.jsonl"),
	);

	const run = Bun.spawn(
		[
			join(import.meta.dirname, "../../../node_modules/.bin/electron"),
			join(dir, "electron.js"),
			`--user-data-dir=${join(dir, "profile")}`,
		],
		{
			env: {
				...process.env,
				SCRUBJAY_ROOT: dir,
				// The reader the app ships, as `electron-vite build` left it.
				SCRUBJAY_READER: at("../../../out/main/reader.js"),
				SCRUBJAY_PLANTED: "planted",
			},
			stdout: "pipe",
			stderr: "pipe",
			timeout: 60_000,
		},
	);
	const [output, errors] = await Promise.all([
		new Response(run.stdout).text(),
		new Response(run.stderr).text(),
	]);
	await run.exited;
	await rm(dir, { recursive: true, force: true });
	const line = output.split("\n").find((l) => l.startsWith("SMOKE "));
	if (!line) throw new Error(`No result (exit ${run.exitCode}): ${errors}`);

	expect(JSON.parse(line.slice("SMOKE ".length))).toEqual({
		records: 1,
		running: 1,
		left: 0,
		planted: false,
		home: false,
		cut: "refused",
	});
}, 90_000);
