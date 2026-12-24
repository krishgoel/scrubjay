/**
 * ChatGPT and Claude exports both hold `conversations.json`. The files beside it
 * tell them apart; alone, only its content can.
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

/** Which export these entries are, reading the file if the names do not say. */
export function exportKind(
	entries: ZipEntry[],
): "chatgpt" | "claude" | undefined {
	const names = entries.map((entry) => entry.name);
	if (chatgptNames(names)) return "chatgpt";
	if (names.some((name) => CLAUDE.has(name)) && claudeNames(names))
		return "claude";
	const file = entries.find((entry) => entry.name === "conversations.json");
	if (!file) return undefined;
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
