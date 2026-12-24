import { expect, test } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const transcript = await Bun.file(
	`${import.meta.dir}/pocket/fixtures/transcript.json`,
).text();

/** Runs the report over an invented home and `Recordings` folder. */
function report(arrange: (recordings: string) => void) {
	const home = mkdtempSync(join(tmpdir(), "report-"));
	const recordings = join(home, "Recordings");
	mkdirSync(recordings);
	try {
		arrange(recordings);
		const run = Bun.spawnSync(
			[process.execPath, `${import.meta.dir}/report.ts`, recordings],
			{ env: { ...process.env, HOME: home }, timeout: 4000 },
		);
		return {
			home,
			code: run.exitCode,
			out: `${run.stdout}${run.stderr}`,
		};
	} finally {
		Bun.spawnSync(["chmod", "-R", "u+rwx", home]);
		rmSync(home, { recursive: true, force: true });
	}
}

const recording = (root: string, name: string, file = "transcript.json") => {
	mkdirSync(join(root, name), { recursive: true });
	writeFileSync(join(root, name, file), transcript);
};

test.each(["transcript.json", "notes.md", "meta.json"])(
	"a pipe named %s is not waited on",
	(name) => {
		const { code, out } = report((root) => {
			recording(root, "2026-03-01_09-00-00");
			const path = join(root, "2026-03-01_09-00-00", name);
			rmSync(path, { force: true });
			Bun.spawnSync(["mkfifo", path]);
		});
		expect(code).toBe(0);
		expect(out).toContain("A recording could not be read.");
	},
);

test.each(["", "2026-03-01_09-00-00"])(
	"an unreadable folder %j does not print its path",
	(folder) => {
		const { home, out } = report((root) => {
			recording(root, "2026-03-01_09-00-00");
			chmodSync(join(root, folder), 0o000);
		});
		expect(out).not.toContain(home);
		expect(out).toContain("could not be");
	},
);

test("only a recording's own transcript is counted", () => {
	const { out } = report((root) => {
		recording(root, "2026-03-01_09-00-00");
		recording(root, "2026-03-01_09-00-00", "backup-transcript.json");
		recording(root, "2026-03-01_09-00-00/backup");
	});
	expect(out).toMatch(/pocket \{\s*files: 1,/);
});

// Listed, then gone or closed to us: here a folder that can be read, not entered.
test("a session file that cannot be looked at stops nothing", () => {
	const { code, out } = report((root) => {
		recording(root, "2026-03-01_09-00-00");
		const project = join(dirname(root), ".claude/projects/p");
		mkdirSync(project, { recursive: true });
		writeFileSync(join(project, "s.jsonl"), "{}\n");
		chmodSync(project, 0o400);
	});
	expect(code).toBe(0);
	expect(out).toContain("A file could not be read.");
	expect(out).toMatch(/pocket \{\s*files: 1,/);
});
