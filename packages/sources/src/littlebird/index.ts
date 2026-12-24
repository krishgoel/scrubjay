import {
	type FileSource,
	type ImportedPart,
	LIMITS,
	type SourceEvent,
} from "@scrubjay/core";
import type { z } from "zod";
import {
	failed,
	noteEvent,
	reasonOf,
	recordEvent,
	splitPart,
	unknown,
} from "../events.ts";
import { visible } from "./hidden.ts";
import * as schema from "./schema.ts";

export { type ChatMatch, matchChats } from "./match.ts";

/** A row as `SELECT data FROM <table>` returns it. */
type Row = { data: string };
export interface LittlebirdRows {
	projects: Iterable<Row>;
	meetings: Iterable<Row>;
	journals: Iterable<Row>;
	threads: Iterable<Row>;
	messages: Iterable<Row>;
}

type Failure = { event: SourceEvent };
function decode<T>(row: Row, shape: z.ZodType<T>): { value: T } | Failure {
	let json: { id?: unknown };
	try {
		json = JSON.parse(row.data);
	} catch {
		return { event: failed("not valid JSON") };
	}
	try {
		const result = shape.safeParse(json);
		return result.success
			? { value: result.data }
			: { event: failed(reasonOf(result.error), json?.id) };
	} catch {
		return { event: failed("too deeply nested", json?.id) };
	}
}

/** Something deliberately left out, counted so that nothing goes quietly. */
const skipped = (what: string) => unknown(`skipped:${what}`);

/** Rows that parse and have not been deleted in Littlebird. */
function* live<T extends { deletedAt?: unknown; deleted_at?: unknown }>(
	rows: Iterable<Row>,
	shape: z.ZodType<T>,
	kind: string,
): Generator<{ value: T } | Failure> {
	for (const row of rows) {
		const read = decode(row, shape);
		if ("event" in read || !(read.value.deletedAt || read.value.deleted_at))
			yield read;
		else yield { event: skipped(`deleted-${kind}`) };
	}
}

/** ProseMirror JSON as markdown-like text. */
function docText(node: schema.DocNode): string {
	if (node.type === "hardBreak") return "\n";
	if (node.text !== undefined) {
		const href = node.marks?.find((mark) => mark.attrs?.href)?.attrs?.href;
		return typeof href === "string" && href !== node.text
			? `${node.text} (${href})`
			: node.text;
	}
	const children = node.content ?? [];
	const blocks = [
		"doc",
		"bulletList",
		"orderedList",
		"listItem",
		"blockquote",
	].includes(node.type);
	const inner = children.map(docText).join(blocks ? "\n" : "");
	// A marker with nothing after it would pass for text.
	if (!inner.trim()) return "";
	if (node.type === "listItem") return `- ${inner.replace(/\n/g, "\n  ")}`;
	if (node.type === "heading") return `## ${inner}`;
	return inner;
}

/** One part per `[Name]: words` line; other lines continue the turn above. */
function turns(id: string, transcript: string): ImportedPart[] {
	const found: { speaker?: string; text: string }[] = [];
	for (const line of transcript.split(/\r?\n/)) {
		// `s`, so that a stray carriage return or U+2028 does not hide the speaker.
		const turn = /^\[([^\]]*)\]:\s?(.*)$/s.exec(line);
		const last = found.at(-1);
		if (turn)
			found.push({
				speaker: (turn[1] ?? "").slice(0, LIMITS.speaker),
				text: turn[2] ?? "",
			});
		else if (!line.trim()) continue;
		else if (last) last.text += `\n${line}`;
		else found.push({ text: line });
	}
	return found.flatMap((turn, index) =>
		splitPart({ externalId: `${id}:${index}`, role: "speaker", ...turn }),
	);
}

function* meetings(
	rows: Iterable<Row>,
	hint: (id: string | null | undefined) => object,
): Generator<SourceEvent> {
	for (const read of live(rows, schema.meeting, "meeting")) {
		if ("event" in read) {
			yield read.event;
			continue;
		}
		const m = read.value;
		const startedAt = m.firstTranscriptAt ?? m.eventStartAt ?? m.createdAt;
		const endedAt = m.lastTranscribedAt ?? m.endedAt;
		const title = (m.name ?? "").slice(0, LIMITS.title);
		yield recordEvent({
			externalId: m.id,
			kind: "meeting",
			title,
			startedAt,
			...(endedAt && { endedAt }),
			participants: (m.attendees ?? [])
				.filter((person) => !person.resource)
				.flatMap((person) => person.display_name || person.email || [])
				.map((name) => name.slice(0, LIMITS.speaker))
				.slice(0, LIMITS.participants),
			...hint(m.projectId),
			parts: turns(m.id, m.personifiedTranscript ?? ""),
		});
		const notes = {
			summary: m.summary ?? "",
			note: m.notes ? docText(m.notes).trim() : "",
		};
		for (const [kind, body] of Object.entries(notes))
			if (body.trim())
				yield noteEvent({
					externalId: `${m.id}:${kind}`,
					kind: kind as keyof typeof notes,
					title: title.slice(0, 300) || `Meeting ${startedAt.slice(0, 10)}`,
					body,
					recordExternalId: m.id,
					writtenAt: endedAt ?? startedAt,
				});
	}
}

function* journals(rows: Iterable<Row>): Generator<SourceEvent> {
	for (const read of live(rows, schema.journal, "journal")) {
		if ("event" in read) yield read.event;
		else if (!read.value.text.trim()) yield skipped("journal-without-text");
		else
			yield noteEvent({
				externalId: read.value.id,
				kind: "note",
				title: read.value.date.slice(0, 10),
				body: read.value.text,
				writtenAt: read.value.createdAt,
			});
	}
}

function* chats(
	threads: Iterable<Row>,
	messages: Iterable<Row>,
	hint: (id: string | null | undefined) => object,
): Generator<SourceEvent> {
	const found = new Map<string, z.infer<typeof schema.thread>>();
	for (const read of live(threads, schema.thread, "thread")) {
		if ("event" in read) yield read.event;
		else found.set(read.value.id, read.value);
	}

	const said = new Map<string, { at: number; part: ImportedPart }[]>();
	for (const read of live(messages, schema.message, "message")) {
		if ("event" in read) {
			yield read.event;
			continue;
		}
		const m = read.value;
		const thread = found.get(m.threadId);
		if (!thread) {
			yield skipped("message-without-thread");
			continue;
		}
		if (m.role !== "user" && m.role !== "assistant") {
			yield unknown(`role:${m.role}`);
			continue;
		}
		const files = m.fileIds?.length ?? 0;
		const marker = `[${files === 1 ? "attachment" : `${files} attachments`}]`;
		const shown = visible(m.content, m.role, thread.origin === "routine");
		const text = [shown.trim() ? shown : "", files ? marker : ""]
			.filter(Boolean)
			.join("\n");
		if (!text) {
			// Most of these only held reasoning or called a tool.
			yield skipped(
				shown === m.content ? "message-without-text" : "message-hidden-only",
			);
			continue;
		}
		if (shown !== m.content) yield unknown("trimmed:hidden-text");
		const list = said.get(m.threadId) ?? [];
		said.set(m.threadId, list);
		// `createdAtMicros` is only the part below the millisecond.
		const at = Date.parse(m.createdAt) * 1000 + (m.createdAtMicros ?? 0);
		const { id: externalId, role, createdAt: saidAt } = m;
		const part: ImportedPart = {
			externalId,
			role: role === "user" ? "user" : "assistant",
			saidAt,
			text,
		};
		for (const piece of splitPart(part)) list.push({ at, part: piece });
	}

	for (const t of found.values()) {
		const list = said.get(t.id);
		if (!list) {
			yield skipped("thread-without-messages");
			continue;
		}
		// A question and its answer can share a time: the question goes first.
		list.sort(
			(a, b) =>
				a.at - b.at ||
				Number(b.part.role === "user") - Number(a.part.role === "user"),
		);
		yield recordEvent({
			externalId: t.id,
			kind: "conversation",
			origin: t.origin,
			title: (t.title ?? "").slice(0, LIMITS.title),
			startedAt: t.createdAt,
			...hint(t.projectId),
			parts: list.map((entry) => entry.part),
		});
	}
}

export const littlebird: FileSource<LittlebirdRows> = {
	kind: "littlebird",
	detect: (names) => names.includes("littlebird.sqlite"),
	*parse(rows) {
		const names = new Map<string, string>();
		for (const read of live(rows.projects, schema.project, "project")) {
			if ("event" in read) yield read.event;
			else names.set(read.value.id, read.value.name);
		}
		const hint = (id: string | null | undefined) => {
			const name = id ? names.get(id)?.slice(0, LIMITS.projectName) : "";
			return id
				? { projectHint: { externalId: id, ...(name && { name }) } }
				: {};
		};
		yield* meetings(rows.meetings, hint);
		yield* journals(rows.journals);
		yield* chats(rows.threads, rows.messages, hint);
	},
};
