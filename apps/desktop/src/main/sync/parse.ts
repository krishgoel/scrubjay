/** One job, inside the reader process: open the files, parse, send what comes. */
import { closeSync, lstatSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { SourceEvent } from "@scrubjay/core";
import { chatgpt } from "@scrubjay/sources/chatgpt";
import { claude } from "@scrubjay/sources/claude";
import { claudeCode } from "@scrubjay/sources/claude_code";
import { codex } from "@scrubjay/sources/codex";
import { kindOf } from "@scrubjay/sources/detect";
import { grok } from "@scrubjay/sources/grok";
import { pocket } from "@scrubjay/sources/pocket";
import { listZip, type ZipEntry } from "@scrubjay/sources/zip";
import { openInside, Refused, readInside, unzstd } from "./open.ts";
import type { Job, Reply } from "./protocol.ts";

const EXPORTS = { chatgpt, claude, grok };
type Kind = keyof typeof EXPORTS;

/** When the last message in one ZIP was said; 0 if none says. */
function newest(kind: Kind, zip: ZipEntry[]) {
	let last = 0;
	for (const event of EXPORTS[kind].parse(zip) as Iterable<SourceEvent>)
		if (event.type === "record")
			for (const { saidAt } of event.record.parts)
				if (saidAt) last = Math.max(last, Date.parse(saidAt));
	return last;
}

/**
 * The ZIP reader takes a path, so it is given each file already checked. The
 * parts of a split export are read as one.
 */
function* exported(
	{ root, path, more = [] }: Job,
	open: typeof openInside,
	found: (kind: Kind) => void,
): Generator<SourceEvent> {
	const files: number[] = [];
	try {
		for (const part of [path, ...more]) files.push(open(root, part));
		const zips: ZipEntry[][] = [];
		const broken: SourceEvent[] = [];
		for (const file of files) {
			try {
				zips.push(listZip(`/dev/fd/${file}`));
			} catch (error) {
				// Only the ZIP reader's own words, which hold nothing from the file.
				broken.push({ type: "failed", reason: reason(error) });
			}
		}
		if (!zips.length)
			throw new Refused((broken[0] as { reason: string }).reason);
		const { kind, problem, notes } = kindOf(zips);
		if (!kind) throw new Refused(problem);
		found(kind);
		yield* broken;
		yield* notes;
		// Oldest first, so that of two copies of a message the newest is kept.
		// Each ZIP is parsed once more for that; ties keep the order given.
		const ordered =
			zips.length > 1
				? zips
						.map((zip) => ({ zip, at: newest(kind, zip) }))
						.sort((a, b) => a.at - b.at)
						.map(({ zip }) => zip)
				: zips;
		const entries = ordered.flatMap((zip, part) =>
			zip.map((entry) => ({ ...entry, part })),
		);
		yield* EXPORTS[kind].parse(entries) as Iterable<SourceEvent>;
	} finally {
		for (const file of files) closeSync(file);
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
	job: Job,
	open: typeof openInside,
	found: (kind: Kind) => void,
): Promise<Iterable<SourceEvent> | AsyncIterable<SourceEvent>> {
	const { source, root, path } = job;
	if (source === "export") return exported(job, open, found);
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
	let kind: Kind | undefined;
	const found = (seen: Kind) => {
		kind = seen;
	};
	try {
		for await (const event of await events(job, open, found))
			send({ id, event });
		send({ id, done: true, ...(kind && { kind }) });
	} catch (error) {
		send({ id, error: reason(error) });
	}
}
