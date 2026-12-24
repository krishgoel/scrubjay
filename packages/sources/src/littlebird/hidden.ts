/**
 * Littlebird writes context of its own into `content`. Only closed blocks in the
 * places it puts them are removed, so a tag someone typed stays. See FORMAT.md.
 */
type Role = "user" | "assistant";
const THINKING = /<lb_think>(?:(?!<lb_think>).)*?<\/lb_think>/gs;

/** Removes blocks that open the text, one after another. */
function leading(text: string, tags: string[]): string {
	for (;;) {
		const rest = text.trimStart();
		const tag = tags.find((name) => rest.startsWith(`<${name}>`));
		if (!tag) return text;
		const end = rest.indexOf(`</${tag}>`);
		// A second opener first means this one was never closed.
		const again = rest.indexOf(`<${tag}>`, 1);
		if (end < 0 || (again >= 0 && again < end)) return text;
		text = rest.slice(end + tag.length + 3);
	}
}

/** Removes blocks that close the text, each starting on its own line. */
function trailing(text: string, tags: string[]): string {
	for (;;) {
		const rest = text.trimEnd();
		const tag = tags.find((name) => rest.endsWith(`</${name}>`));
		if (!tag) return text;
		const start = rest.lastIndexOf(`<${tag}>`);
		if (start < 0 || !/(^|\n)[ \t]*$/.test(rest.slice(0, start))) return text;
		text = rest.slice(0, start);
	}
}

export function visible(content: string, role: Role, routine: boolean): string {
	let kept = content;
	if (role === "assistant") {
		if (content.trimStart().startsWith("<lb_think>"))
			kept = content.replace(THINKING, "");
	} else if (routine) {
		kept = trailing(leading(content, ["routine-preamble"]), [
			"system",
			"routine-preamble",
		]);
	} else if (!leading(content, ["system", "lb_msg_channel_system"]).trim()) {
		// Elsewhere Littlebird's blocks are the whole message.
		kept = "";
	}
	return kept === content ? content : kept.trim();
}
