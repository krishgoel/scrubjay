/**
 * Which export a ZIP is. ChatGPT and Claude both hold `conversations.json`: the
 * files beside it tell them apart; alone, only its content can.
 */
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
export const damaged = (entries: ZipEntry[]) =>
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
		// The first of the two, as either may hold the other further in.
		const key =
			/"(mapping|chat_messages)"\s*:/.exec(head) ??
			/"(messages)"\s*:/.exec(head);
		if (key) return key[1] === "mapping" ? "chatgpt" : "claude";
	} catch {
		// Unreadable: the parser that tries it will say so.
	}
	return undefined;
}

/** A file some export holds, whether or not it is read. */
export const exportFile = ({ name, path }: ZipEntry) =>
	conversations(name) ||
	CHATGPT.has(name) ||
	CLAUDE.has(name) ||
	MEMORY.test(path) ||
	name === GROK;

/**
 * Which export these entries are: what the conversations files hold, and only
 * where that says nothing, the file names.
 */
export function exportKind(
	entries: ZipEntry[],
): "chatgpt" | "claude" | "grok" | undefined {
	for (const file of entries) {
		if (!conversations(file.name)) continue;
		const kind = contentOf(file);
		if (kind) return kind;
	}
	const names = entries.map((entry) => entry.name);
	if (names.includes(GROK)) return "grok";
	if (chatgptNames(names)) return "chatgpt";
	const claude = names.some((name) => CLAUDE.has(name)) && claudeNames(names);
	return claude || hasMemory(entries.map((entry) => entry.path))
		? "claude"
		: undefined;
}
