import { cleanMarkers } from "../markers.ts";
import { attachment, type Message, part } from "./schema.ts";

/** Custom instructions and memory. Counted, never imported. */
const PRIVATE_CONTEXT = new Set([
	"user_editable_context",
	"model_editable_context",
]);
const REASONING = new Set(["thoughts", "reasoning_recap"]);
/** Known plumbing that only tools write. */
const TOOL_TRAFFIC = new Set([
	"execution_output",
	"tether_browsing_display",
	"tether_browsing_code",
	"tether_quote",
	"sonic_webpage",
	"system_error",
	"computer_output",
	"app_pairing_content",
]);
/** A replacement pattern that matches the whole of a canvas. */
const EVERYTHING = /^(\(\?s\))?\^?(\.\*|\[\\s\\S\]\*)\$?$/;

export interface Said {
	text: string;
	/** Why something was left out. */
	skipped: string[];
	/** Types the parser does not recognise. */
	unknown: string[];
}

const nothing = (...skipped: string[]): Said => ({
	text: "",
	skipped,
	unknown: [],
});

/** The text of a message, wherever this export put it. */
function raw({ content }: Message): string {
	const parts = content.parts?.filter((p) => typeof p === "string").join("\n");
	return content.text || parts || "";
}

function parsed(text: string): {
	name?: unknown;
	content?: unknown;
	updates?: unknown;
} {
	try {
		return JSON.parse(text) ?? {};
	} catch {
		return {};
	}
}

/** A canvas is a document the user asked for, sent as a tool call. */
function canvas(message: Message): Said {
	const { content } = parsed(raw(message));
	return {
		...nothing(),
		text: typeof content === "string" ? content : raw(message),
	};
}

/** An edit that replaces everything holds the whole new text. */
function canvasEdit(message: Message): Said {
	const { updates } = parsed(raw(message));
	const result = nothing();
	for (const update of Array.isArray(updates) ? updates : [updates]) {
		const { pattern, replacement } = (update ?? {}) as Record<string, unknown>;
		if (
			typeof pattern === "string" &&
			EVERYTHING.test(pattern) &&
			typeof replacement === "string"
		)
			result.text = replacement;
		else result.skipped.push("canvas-edit");
	}
	return result;
}

/** Words and files typed or spoken by the user, or answered to them. */
function speech(message: Message): Said {
	const { content, metadata } = message;
	const result = nothing();
	let voice = false;
	let transcript = false;
	const pieces = (content.parts ?? []).map((value) => {
		if (typeof value === "string") return value;
		const piece = part.safeParse(value).data;
		const kind = piece?.content_type;
		if (kind === "audio_transcription") transcript = true;
		if (kind === "image_asset_pointer") return "[image]";
		if (kind?.includes("audio")) voice ||= kind !== "audio_transcription";
		if (kind?.endsWith("asset_pointer")) {
			if (!kind.includes("audio")) result.skipped.push("asset");
			return "";
		}
		// Take the words even of a part with no type, or a type we do not know.
		if (kind && kind !== "text" && kind !== "audio_transcription")
			result.unknown.push(`part:${kind}`);
		else if (piece?.text == null) result.unknown.push("part:unreadable");
		return piece?.text ?? "";
	});
	if (voice && !transcript) result.skipped.push("voice-without-transcript");
	let text = pieces.filter(Boolean).join("\n");
	const readable = metadata?.model_dil_v2?.fallbackMarkdown;
	if (readable?.trim()) text = readable;
	else if (content.text && !text.includes(content.text)) {
		if (text) result.unknown.push("text-differs-from-parts");
		text = [text, content.text].filter(Boolean).join("\n");
	}
	if (message.author.role === "assistant") text = cleanMarkers(text);
	const files = (metadata?.attachments ?? []).map((value) => {
		const file = attachment.safeParse(value).data;
		if (!file) result.skipped.push("nameless-file");
		return file ? `[file: ${file.name}]` : "";
	});
	result.text = [text, ...files].filter(Boolean).join("\n");
	return result;
}

/** What one message adds to the chat, and what is left out of it. */
function read(message: Message): Said {
	const { content, author, recipient, metadata } = message;
	const type = content.content_type;
	if (PRIVATE_CONTEXT.has(type)) return nothing("custom-instructions");
	const has = !!(content.parts?.some(Boolean) || content.text);
	if (metadata?.is_visually_hidden_from_conversation)
		return nothing(has ? "hidden-message" : "message-without-text");
	if (author.role === "tool") {
		const image = content.parts?.some(
			(p) => part.safeParse(p).data?.content_type === "image_asset_pointer",
		);
		return nothing(image ? "tool-image" : "tool-message");
	}
	if (REASONING.has(type)) return nothing("reasoning");
	if (TOOL_TRAFFIC.has(type)) return nothing("tool-message");
	if (author.role !== "user" && author.role !== "assistant")
		return has
			? { ...nothing(), unknown: [`role:${author.role}`] }
			: nothing("message-without-text");

	if (recipient && recipient !== "all") {
		if (recipient === "canmore.create_textdoc") return canvas(message);
		if (recipient === "canmore.update_textdoc") return canvasEdit(message);
		return nothing("tool-call");
	}
	if (type === "code") {
		// Only a reply can be a call with its recipient left off.
		if (recipient === "all" || author.role === "user")
			return { ...nothing(), text: raw(message) };
		// Newer exports drop the recipient, leaving a call and a canvas alike.
		const document = parsed(raw(message));
		return typeof document.content === "string" &&
			typeof document.name === "string"
			? canvas(message)
			: nothing("tool-call");
	}
	if (type !== "text" && type !== "multimodal_text")
		return { ...nothing(), unknown: [`content:${type}`] };
	return speech(message);
}

export function said(message: Message): Said {
	const result = read(message);
	if (!result.text && !result.skipped.length && !result.unknown.length)
		result.skipped.push("message-without-text");
	return result;
}
