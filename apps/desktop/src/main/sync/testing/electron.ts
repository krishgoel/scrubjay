// The reader as Electron runs it: what Bun cannot show. Prints one SMOKE line.
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { app } from "electron";
import { spawnReader } from "../electron.ts";
import { unzstd } from "../open.ts";
import { createReader } from "../reader.ts";

const root = process.env.SCRUBJAY_ROOT ?? "";
const job = {
	source: "claude_code" as const,
	root,
	path: join(root, "s.jsonl"),
};
const built = () => spawnReader(process.env.SCRUBJAY_READER);
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const readers = () =>
	app.getAppMetrics().filter((m) => m.name === "Scrubjay reader").length;

/** Names of the variables the reader's process is given. */
const names = () =>
	new Promise<string[]>((done) => {
		const probe = spawnReader(join(import.meta.dirname, "env.js"));
		probe.listen(
			(data) => {
				done(data as string[]);
				probe.kill();
			},
			() => {},
		);
		probe.send({ ...job, id: 1 });
	});

async function run() {
	const reader = createReader({ spawn: built });
	const read = await reader.read(job);
	const running = readers();
	reader.close();

	for (const delay of [0, 1, 2, 5, 10, 20, 50, 100]) {
		const early = createReader({ spawn: built });
		const reading = early.read(job);
		setTimeout(() => early.close(), delay);
		await reading;
	}
	await wait(2000);
	const left = readers();

	const given = await names();

	const whole = zstdCompressSync(Buffer.from("x\n".repeat(100_000)));
	const cut = await unzstd(whole.subarray(0, whole.length - 8)).then(
		() => "accepted",
		() => "refused",
	);

	return {
		records:
			"events" in read
				? read.events.filter((e) => e.type === "record").length
				: read.error,
		running,
		left,
		planted: given.includes("SCRUBJAY_PLANTED"),
		home: given.includes("HOME"),
		cut,
	};
}

app.dock?.hide();
app.whenReady().then(async () => {
	console.log(`SMOKE ${JSON.stringify(await run())}`);
	app.exit();
});
