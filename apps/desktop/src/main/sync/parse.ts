/** One job, inside the reader process: open the files, parse, send what comes. */
import { closeSync, existsSync, statSync } from "node:fs";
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
function* exported(root: string, path: string) {
	const file = openInside(root, path);
	try {
		yield* chatgpt.parse(listZip(`/dev/fd/${file}`)) as Iterable<SourceEvent>;
	} finally {
		closeSync(file);
	}
}

async function events({
	source,
	root,
	path,
}: Job): Promise<Iterable<SourceEvent> | AsyncIterable<SourceEvent>> {
	if (source === "chatgpt") return exported(root, path);
	if (source === "pocket") {
		const at = (name: string) => join(path, name);
		const text = (name: string) => readInside(root, at(name)).toString("utf8");
		return pocket.parse({
			folder: basename(path),
			transcript: text("transcript.json"),
			...(existsSync(at("meta.json")) && { meta: text("meta.json") }),
			...(existsSync(at("notes.md")) && {
				notes: {
					text: text("notes.md"),
					modifiedAt: statSync(at("notes.md")).mtime.toISOString(),
				},
			}),
		});
	}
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

export async function handle(job: Job, send: (reply: Reply) => void) {
	const { id } = job;
	try {
		for await (const event of await events(job)) send({ id, event });
		send({ id, done: true });
	} catch (error) {
		send({ id, error: reason(error) });
	}
}
