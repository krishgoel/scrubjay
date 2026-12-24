import { type Message, part } from "./schema.ts";

/** Known types that are plumbing, reasoning or tool traffic, not chat. */
const NOT_CHAT = new Set([
	"thoughts",
	"reasoning_recap",
	"execution_output",
	"tether_browsing_display",
	"tether_browsing_code",
	"tether_quote",
	"sonic_webpage",
	"system_error",
	"computer_output",
	"app_pairing_content",
]);
/** Custom instructions and memory. Counted, never imported. */
const PRIVATE_CONTEXT = new Set([
	"user_editable_context",
	"model_editable_context",
]);

// Citation markers are private-use characters around a kind and a payload. An
// entity carries words of the sentence; the rest point at sources.
const ENTITY = /^entity\ue202\["[^"]*","([^"]*)"/;

/** One pass: a pattern spanning the markers is quadratic if one never closes. */
function clean(text: string): string {
	const pieces = text.split("\ue201");
	const tail = pieces.pop() ?? "";
	const kept = pieces.map((piece) => {
		const at = piece.indexOf("\ue200");
		if (at < 0) return piece;
		return piece.slice(0, at) + (ENTITY.exec(piece.slice(at + 1))?.[1] ?? "");
	});
	return [...kept, tail]
		.join("")
		.replace(/[\ue200-\ue204]/g, "")
		.trim();
}

/** What one message adds to the chat: its text, or the types to count. */
export function said(message: Message): { text: string; unknown: string[] } {
	const { content, author, recipient } = message;
	const type = content.content_type;
	const nothing = { text: "", unknown: [] as string[] };
	const has = !!(content.parts?.some(Boolean) || content.text);

	if (
		PRIVATE_CONTEXT.has(type) ||
		message.metadata?.is_visually_hidden_from_conversation
	)
		return has || PRIVATE_CONTEXT.has(type)
			? { text: "", unknown: [`hidden:${type}`] }
			: nothing;
	if (author.role === "tool" || NOT_CHAT.has(type)) return nothing;
	if (author.role !== "user" && author.role !== "assistant")
		return has ? { text: "", unknown: [`role:${author.role}`] } : nothing;

	if (recipient && recipient !== "all") {
		// A canvas is a document the user asked for, sent as a tool call.
		if (recipient === "canmore.create_textdoc") return canvas(content.text);
		if (recipient === "canmore.update_textdoc")
			return { text: "", unknown: [`tool_call:${recipient}`] };
		return nothing;
	}
	if (type === "code") return { text: clean(content.text ?? ""), unknown: [] };
	if (type !== "text" && type !== "multimodal_text")
		return { text: "", unknown: [`content:${type}`] };

	const unknown: string[] = [];
	const pieces = (content.parts ?? []).map((raw) => {
		if (typeof raw === "string") return raw;
		const piece = part.safeParse(raw).data;
		const kind = piece?.content_type ?? "unreadable";
		if (kind === "text" || kind === "audio_transcription")
			return piece?.text ?? "";
		if (kind === "image_asset_pointer") return "[image]";
		// The transcription part carries the words.
		if (!kind.endsWith("asset_pointer")) unknown.push(`part:${kind}`);
		return "";
	});
	return { text: clean(pieces.filter(Boolean).join("\n")), unknown };
}

function canvas(raw: string | null | undefined) {
	try {
		const { content } = JSON.parse(raw ?? "");
		if (typeof content === "string") return { text: content, unknown: [] };
	} catch {}
	return { text: raw ?? "", unknown: [] };
}
