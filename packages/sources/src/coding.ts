/** What the two coding-agent sources share: they read logs of the same shape. */
import { createHash } from "node:crypto";
import {
	importedRecord,
	LIMITS,
	ROUTINE_MARKER,
	type SourceEvent,
	timestamp,
} from "@scrubjay/core";
import { z } from "zod";
import { redact } from "./redact.ts";
import { parseJson } from "./zip.ts";

const block = (tags: string) => `<(${tags})(?:\\s[^>]*)?>[\\s\\S]*?<\\/\\1>`;
/** Added around what was typed; imported sessions carry these into Codex. */
const CLAUDE_TAGS =
	"system[-_]instruction|system-reminder|task-notification|user-prompt-submit-hook|ide_opened_file|ide_selection|command-(?:name|message)|local-command-(?:stdout|stderr|caveat)|bash-(?:stdout|stderr)";
const CODEX_TAGS =
	"environment_context|user_instructions|turn_aborted|skill|subagent_notification";
const HARNESS = {
	claude: new RegExp(`^\\s*${block(CLAUDE_TAGS)}`),
	codex: new RegExp(
		`^\\s*(?:${block(`${CLAUDE_TAGS}|${CODEX_TAGS}`)}|# AGENTS\\.md instructions[^\\n]*\\n\\s*<INSTRUCTIONS>[\\s\\S]*?<\\/INSTRUCTIONS>|<image name=[^>]{0,500}>(?=\\s*$)|<\\/image>(?=\\s*$))`,
	),
};
/** Typed by the person after a slash command or `!`, so only unwrapped. */
const TYPED = /^\s*<(command-args|bash-input)>([\s\S]*)<\/\1>/;
/** Codex's `!`: the command was typed, its result was not. */
const SHELL = /^\s*<user_shell_command>([\s\S]*?)<\/user_shell_command>/;

// `indexOf`, because a lazy pattern rescans from every unclosed `<command>`.
function command(inner: string): string {
	const start = inner.indexOf("<command>");
	// The command may quote its own closing tag; the result follows the real one.
	const result = inner.search(/<\/command>\s*<result>/);
	const end = result < 0 ? inner.lastIndexOf("</command>") : result;
	return start < 0 || end < 0 ? "" : inner.slice(start + 9, end);
}

const INTERRUPTED = /^\[Request interrupted by user(?: for tool use)?\]$/;

/** What the person typed: a message with the harness's own text taken off. */
export function typed(
	text: string,
	tool: keyof typeof HARNESS,
): { text: string; skipped?: "harness" | "interrupted" } {
	let rest = text;
	while (HARNESS[tool].test(rest)) rest = rest.replace(HARNESS[tool], "");
	rest = rest
		.replace(TYPED, "$2")
		.replace(SHELL, (_block, inner: string) => command(inner))
		.trim();
	if (INTERRUPTED.test(rest)) return { text: "", skipped: "interrupted" };
	return rest ? { text: rest } : { text: "", skipped: "harness" };
}

export const time = timestamp;

/** What the person typed when refusing a tool call. */
export function refusal(result: string): string | undefined {
	if (!result.startsWith("The user doesn't want to proceed")) return;
	const marker = "the user said:\n";
	const start = result.indexOf(marker);
	if (start < 0) return;
	// The first marker is the harness's; the reason may repeat it.
	const said = result.slice(start + marker.length);
	return said.split("\n\nNote: The user's next message")[0]?.trim();
}
/** A message's text: a plain string, or blocks of which some are text. */
export const content = z.union([
	z.string(),
	z.array(z.looseObject({ type: z.string(), text: z.unknown().optional() })),
]);

/** Everything left out is counted, under why it was. */
export const skipped = (why: string): SourceEvent => ({
	type: "unknown",
	what: `skipped:${why}`,
});

/** Type names come from the file: only plain ones that are no secret pass. */
export const unknown = (what: unknown, prefix = ""): SourceEvent => ({
	type: "unknown",
	what: `${prefix}${plain(what) ? what : "other"}`,
});

const plain = (what: unknown) =>
	typeof what === "string" &&
	/^[\w.-]{1,40}$/.test(what) &&
	redact(what) === what;

/** Parses JSON lines. A last line with no newline is still being written. */
export function* jsonLines(text: string): Iterable<{
	number: number;
	value?: Record<string, unknown>;
	unfinished?: true;
}> {
	const lines = text.split("\n");
	for (const [index, line] of lines.entries()) {
		if (!line.trim()) continue;
		const number = index + 1;
		let value: unknown;
		try {
			value = parseJson(Buffer.from(line));
		} catch {
			if (number === lines.length) return yield { number, unfinished: true };
		}
		const object = z.looseObject({}).safeParse(value);
		yield object.success ? { number, value: object.data } : { number };
	}
}

export const badLine = (number: number): SourceEvent => ({
	type: "failed",
	reason: `Line ${number} could not be read.`,
});

export interface Message {
	id: string;
	role: "user" | "assistant";
	at: string;
	text: string;
}

/** Truncates without leaving half a surrogate pair. */
export const cut = (text: string, max: number) =>
	text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");

/** The database refuses NUL and half a pair, which would cost the record. */
export const storable = (text: string) =>
	text.replaceAll("\0", "").replace(/\p{Surrogate}/gu, "\uFFFD");

/** Cleaning alone could turn two ids into one, so a changed id is marked. */
const storableId = (id: string) => {
	const clean = storable(id);
	if (clean === id) return id;
	// `JSON.stringify` spells out what was removed or replaced.
	const mark = createHash("sha256").update(JSON.stringify(id)).digest("hex");
	return `${cut(clean, 200)}~${mark.slice(0, 16)}`;
};

/** Long text becomes several parts, never cutting a surrogate pair. */
export function split(text: string): string[] {
	const pieces = [];
	for (let start = 0; start < text.length; ) {
		const piece = cut(text.slice(start), LIMITS.partText);
		pieces.push(piece);
		start += piece.length;
	}
	return pieces;
}

/** The routine's first call. Only a call counts, so pasting its prompt does not. */
export const MCP_ROUTINE_TOOL = /^mcp__[\w-]+__get_pending$/;

/** The prompt's line, whole: a scheduler may put its own text around it. */
const ROUTINE = new RegExp(
	`^[ \\t]*${ROUTINE_MARKER.replace(/[[\]]/g, "\\$&")}[ \\t\\r]*$`,
	"m",
);

/**
 * Whether a session is the daily routine's: the line, in anything sent to the
 * model up to the person's first words, and a call to fetch the work.
 */
export function routineRun() {
	let prompted = false;
	let spoken = false;
	let called = false;
	return {
		/** Raw text, including any that is not imported. */
		heard(body: z.infer<typeof content>) {
			if (spoken) return;
			const texts =
				typeof body === "string" ? [body] : body.map((block) => block.text);
			prompted ||= texts.some(
				(text) => typeof text === "string" && ROUTINE.test(text),
			);
		},
		/** The person's first words are in. */
		spoke() {
			spoken = true;
		},
		fetched() {
			called = true;
		},
		origin: () => (prompted && called ? "routine" : "main"),
	} as const;
}

/** One session as a record: in time order, the file's where equal, redacted. */
export function* session(input: {
	id: string;
	title: string | undefined;
	folder: string | undefined;
	origin: "main" | "routine";
	messages: Message[];
}): Iterable<SourceEvent> {
	// Resumed and compacted sessions can repeat a message.
	const unique = new Map<string, Message>();
	for (const raw of input.messages) {
		const message = { ...raw, id: storableId(raw.id) };
		const kept = unique.get(message.id);
		if (!kept) unique.set(message.id, message);
		else if (kept.text === message.text) yield skipped("repeat");
		else yield skipped("same-id-different-text");
	}
	const messages = [...unique.values()].sort(
		(a, b) => Date.parse(a.at) - Date.parse(b.at),
	);
	const [first] = messages;
	if (!first) return yield skipped("empty-session");
	const parts = messages.flatMap((message) =>
		split(redact(storable(message.text))).map((text, index) => ({
			externalId: index ? `${message.id}#${index + 1}` : message.id,
			role: message.role,
			saidAt: message.at,
			text,
		})),
	);
	const opening = messages.find((m) => m.role === "user") ?? first;
	const title = input.title || opening.text.split("\n", 1)[0] || "";
	const record = importedRecord.safeParse({
		externalId: storableId(input.id),
		kind: "conversation",
		origin: input.origin,
		title: cut(redact(storable(title)), LIMITS.title),
		startedAt: first.at,
		endedAt: messages.at(-1)?.at,
		...(input.folder && {
			projectHint: {
				folder: cut(redact(storable(input.folder)), LIMITS.folder),
			},
		}),
		parts,
	});
	yield record.success
		? { type: "record", record: record.data }
		: { type: "failed", reason: "The session does not fit a record." };
}
