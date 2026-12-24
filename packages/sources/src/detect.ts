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

/** Claude's memory export, on its own: nothing in it is imported yet. */
export const memoryOnly = (paths: string[]) =>
	paths.some((path) => MEMORY.test(path)) &&
	!holds(paths.map((path) => path.split("/").at(-1) ?? ""));

/** The export a conversations file belongs to, going by what is in it. */
function contentOf(file: ZipEntry): "chatgpt" | "claude" | undefined {
	try {
		const json = parseJson(file.read()) as { conversations?: unknown } | null;
		const chats = [json?.conversations ?? json].flat();
		// Any chat will do: exports can hold junk entries.
		const has = (key: string) =>
			chats.some(
				(chat) => !!chat && typeof chat === "object" && key in (chat as object),
			);
		if (has("mapping")) return "chatgpt";
		if (has("chat_messages") || has("messages")) return "claude";
	} catch {
		// Unreadable: the parser that tries it will say so.
	}
	return undefined;
}

/**
 * Which export these entries are: what the conversations files hold, and only
 * where that says nothing, the file names.
 */
export function exportKind(
	entries: ZipEntry[],
): "chatgpt" | "claude" | "grok" | undefined {
	for (const file of entries) {
		if (file.name !== "conversations.json" && !numbered(file.name)) continue;
		const kind = contentOf(file);
		if (kind) return kind;
	}
	const names = entries.map((entry) => entry.name);
	if (names.includes(GROK)) return "grok";
	if (chatgptNames(names)) return "chatgpt";
	const claude = names.some((name) => CLAUDE.has(name)) && claudeNames(names);
	return claude || memoryOnly(entries.map((entry) => entry.path))
		? "claude"
		: undefined;
}
