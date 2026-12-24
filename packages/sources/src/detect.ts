/**
 * Which export a ZIP is. ChatGPT and Claude both hold `conversations.json`: the
 * files beside it tell them apart; alone, only its content can.
 */
import type { SourceEvent } from "@scrubjay/core";
import { parseJson, type ZipEntry } from "./zip.ts";

const CHATGPT = new Set([
	"chat.html",
	"user.json",
	"user_settings.json",
	"export_manifest.json",
	"message_feedback.json",
	"shared_conversations.json",
	"library_files.json",
	"conversation_asset_file_names.json",
]);
const CLAUDE = new Set(["users.json", "projects.json", "memories.json"]);
const numbered = (name: string) => /^conversations-\d+\.json$/.test(name);
const holds = (names: string[]) =>
	names.some((name) => name === "conversations.json" || numbered(name));
const chatgptMark = (name: string) => CHATGPT.has(name) || numbered(name);

/** True only when the names alone are enough. Only ChatGPT numbers its files. */
export const chatgptNames = (names: string[]) =>
	names.some(numbered) ||
	(holds(names) &&
		names.some(chatgptMark) &&
		!names.some((n) => CLAUDE.has(n)));

/** A lone `conversations.json` counts: Claude's split export is just that. */
export const claudeNames = (names: string[]) =>
	names.includes("conversations.json") && !names.some(chatgptMark);

/** `memories.json`, or in newer exports `memories/<account>.json`. */
const MEMORY = /(^|\/)(memories\.json|memories\/[^/]+\.json)$/;
const GROK = "prod-grok-backend.json";

const base = (path: string) => path.split("/").at(-1) ?? "";
const hasMemory = (paths: string[]) =>
	paths.some((path) => MEMORY.test(path)) && !holds(paths.map(base));

/** Claude's memory export, on its own: nothing in it is imported yet. */
export const memoryOnly = (paths: string[]) =>
	hasMemory(paths) &&
	paths.every(
		(path) =>
			!path.endsWith(".json") ||
			MEMORY.test(path) ||
			base(path) === "users.json",
	);

const conversations = (name: string) =>
	name === "conversations.json" || numbered(name);

/** True when a conversations file is there and cannot be read. */
const damaged = (entries: ZipEntry[]) =>
	entries.some((file) => {
		if (!conversations(file.name)) return false;
		try {
			parseJson(file.read());
			return false;
		} catch {
			return true;
		}
	});

/** Enough to reach the first chat's keys. */
const HEAD = 1_000_000;

/**
 * The export a conversations file belongs to, going by the keys at its start:
 * parsing it all here as well as in the parser would need the memory twice.
 */
function contentOf(file: ZipEntry): "chatgpt" | "claude" | undefined {
	try {
		const head = file.read().subarray(0, HEAD).toString("latin1");
		// The first of them: a tool's input further in may use any of these names.
		const key = /"(mapping|chat_messages|messages)"\s*:/.exec(head);
		if (key) return key[1] === "mapping" ? "chatgpt" : "claude";
	} catch {
		// Unreadable: the parser that tries it will say so.
	}
	return undefined;
}

/** A file some export holds, whether or not it is read. */
const exportFile = ({ name, path }: ZipEntry) =>
	conversations(name) ||
	CHATGPT.has(name) ||
	CLAUDE.has(name) ||
	MEMORY.test(path) ||
	name === GROK;

/** The export a file says it is: by what it holds, or Grok's own name. */
function saidBy(entries: ZipEntry[]) {
	for (const file of entries) {
		if (!conversations(file.name)) continue;
		const kind = contentOf(file);
		if (kind) return kind;
	}
	return entries.some((entry) => entry.name === GROK) ? "grok" : undefined;
}

/**
 * Which export these entries are: what the files hold, and only where that says
 * nothing, their names.
 */
export function exportKind(
	entries: ZipEntry[],
): "chatgpt" | "claude" | "grok" | undefined {
	const said = saidBy(entries);
	if (said) return said;
	const names = entries.map((entry) => entry.name);
	if (chatgptNames(names)) return "chatgpt";
	const claude = names.some((name) => CLAUDE.has(name)) && claudeNames(names);
	return claude || hasMemory(entries.map((entry) => entry.path))
		? "claude"
		: undefined;
}

/**
 * The one export these ZIPs are, or why they can't be read as one, and what to
 * report beside the parser's own events. Only what a file holds, or Grok's own
 * name, sets one ZIP against another.
 */
export function kindOf(zips: ZipEntry[][]) {
	const said = new Set(zips.flatMap((zip) => saidBy(zip) ?? []));
	const entries = zips.flat();
	const names = entries.map((entry) => entry.name);
	// Grok has no conversations file, so one beside it is another service's.
	if (said.size > 1 || (names.includes(GROK) && holds(names)))
		return { problem: "These files are from different services." };
	// A part of a split export may be named only by the others.
	const [kind = exportKind(entries)] = said;
	const notes: SourceEvent[] = [];
	if (!zips.every((zip) => zip.some(exportFile)))
		notes.push({
			type: "failed",
			reason: "One of the ZIPs holds nothing that can be imported.",
		});
	if (kind) return { kind, notes };
	return {
		problem: damaged(entries)
			? "The conversations file in that export is damaged."
			: "That is not a ChatGPT, Claude or Grok export.",
	};
}
