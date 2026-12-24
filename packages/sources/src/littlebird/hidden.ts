/**
 * Littlebird writes context of its own into `content`. Only closed blocks in the
 * places it puts them are removed, so a tag someone typed stays. See FORMAT.md.
 *
 * Both walk the text by position: copying the remainder for each block makes many
 * blocks cost the square of their size.
 */
type Role = "user" | "assistant";
const SPACE = /\s/;
const SPACES = /\s*/y;
const OPENS_LINE = /[ \t\r]*\n/y;

/** Removes blocks that open the text, one after another. */
function leading(text: string, tags: string[]): string {
	let kept = 0;
	for (;;) {
		SPACES.lastIndex = kept;
		SPACES.exec(text);
		const at = SPACES.lastIndex;
		const tag = tags.find((name) => text.startsWith(`<${name}>`, at));
		if (!tag) break;
		const inside = at + tag.length + 2;
		const end = text.indexOf(`</${tag}>`, inside);
		// A second opener first means this one was never closed.
		if (end < 0 || text.slice(inside, end).includes(`<${tag}>`)) break;
		kept = end + tag.length + 3;
	}
	return text.slice(kept);
}

/** Where the text before `at` ends, and how many line breaks follow it. */
function gap(text: string, at: number) {
	let end = at;
	let breaks = 0;
	while (end > 0 && SPACE.test(text.charAt(end - 1)))
		if (text.charAt(--end) === "\n") breaks++;
	return { end, breaks };
}

/**
 * Removes blocks that close the text. With `ownLines`, only one that follows a
 * blank line and whose opening tag is alone on its line.
 */
function trailing(text: string, tags: string[], ownLines = false): string {
	let { end } = gap(text, text.length);
	for (;;) {
		const tag = tags.find((name) => text.endsWith(`</${name}>`, end));
		if (!tag) break;
		const open = `<${tag}>`;
		const start = text.lastIndexOf(open, end - 1);
		if (start < 0) break;
		const before = gap(text, start);
		OPENS_LINE.lastIndex = start + open.length;
		if (ownLines && (before.breaks < 2 || !OPENS_LINE.test(text))) break;
		end = before.end;
	}
	return text.slice(0, end);
}

export function visible(content: string, role: Role, routine: boolean): string {
	let kept = content;
	if (role === "assistant") {
		kept = trailing(leading(content, ["lb_think"]), ["lb_think"]);
	} else if (routine) {
		kept = trailing(
			leading(content, ["routine-preamble"]),
			["system", "routine-preamble"],
			true,
		);
	} else if (!leading(content, ["system", "lb_msg_channel_system"]).trim()) {
		// Elsewhere Littlebird's blocks are the whole message.
		kept = "";
	}
	// Nothing removed: leave the message exactly as it was.
	return kept.trim() === content.trim() ? content : kept.trim();
}
