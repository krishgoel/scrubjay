/** One job, inside the reader process: open the files, parse, send what comes. */
import { closeSync, lstatSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { SourceEvent } from "@scrubjay/core";
import { chatgpt } from "@scrubjay/sources/chatgpt";
import { claudeCode } from "@scrubjay/sources/claude_code";
import { codex } from "@scrubjay/sources/codex";
import { pocket } from "@scrubjay/sources/pocket";
import { listZip } from "@scrubjay/sources/zip";
import { openInside, Refused, readInside, unzstd } from "./open.ts";
import type { Job, Reply } from "./protocol.ts";

/** The ZIP reader takes a path, so it is given the file already checked. */
function* exported(root: string, path: string, open: typeof openInside) {
	const file = open(root, path);
	try {
		yield* chatgpt.parse(listZip(`/dev/fd/${file}`)) as Iterable<SourceEvent>;
	} finally {
		closeSync(file);
	}
}

/** `notes.md` and `meta.json` are extras: a bad one is reported, not fatal. */
function* recording(root: string, path: string): Iterable<SourceEvent> {
	const text = (name: string) =>
		readInside(root, join(path, name)).toString("utf8");
	const bad: SourceEvent[] = [];
	const extra = <T>(name: string, read: (at: string) => T): T | undefined => {
		try {
			// `lstat`, so that a link leading nowhere counts as there.
			const at = join(path, name);
			if (lstatSync(at, { throwIfNoEntry: false })) return read(at);
		} catch {
			bad.push({ type: "failed", reason: `${name} could not be read.` });
		}
		return undefined;
	};
	const meta = extra("meta.json", () => text("meta.json"));
	const notes = extra("notes.md", (at) => ({
		text: text("notes.md"),
		modifiedAt: statSync(at).mtime.toISOString(),
	}));
	yield* pocket.parse({
		folder: basename(path),
		transcript: text("transcript.json"),
		...(meta !== undefined && { meta }),
		...(notes && { notes }),
	});
	yield* bad;
}

async function events(
	{ source, root, path }: Job,
	open: typeof openInside,
): Promise<Iterable<SourceEvent> | AsyncIterable<SourceEvent>> {
	if (source === "chatgpt") return exported(root, path, open);
	if (source === "pocket") return recording(root, path);
	const data = readInside(root, path);
	const plain = path.endsWith(".zst") ? await unzstd(data) : data;
	const parser = source === "codex" ? codex : claudeCode;
	return parser.parse(plain.toString("utf8"));
}

/** Node's own errors name paths, so only reasons written here are passed on. */
const reason = (error: unknown) =>
	error instanceof Refused ||
	(error instanceof Error && error.message.startsWith("ZIP "))
		? error.message.slice(0, 200)
		: "The file could not be read.";

export async function handle(
	job: Job,
	send: (reply: Reply) => void,
	open = openInside,
) {
	const { id } = job;
	try {
		for await (const event of await events(job, open)) send({ id, event });
		send({ id, done: true });
	} catch (error) {
		send({ id, error: reason(error) });
	}
}
