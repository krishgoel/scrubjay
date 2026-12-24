// What every AI is told about Scrubjay, and how it is put into a tool's instruction file. Every session pays
// for these words, so they stay short.
import { serverInstructions } from "@scrubjay/core";
import { UserError } from "../bridge.ts";

/** The MCP server's own instructions, then what only an instruction file needs to say. */
export const INSTRUCTIONS = `## Scrubjay

${serverInstructions}
- Save with remember only what the user said or clearly showed.
- When something saved has changed, use revise_memory instead of saving it again.`;

const START = "<!-- scrubjay:start -->";
const END = "<!-- scrubjay:end -->";
// Both marker lines, with the line break after the second.
const BLOCK = new RegExp(
	`^${START}\\r?$[\\s\\S]*?^${END}(?:\\r?\\n|(?![\\s\\S]))`,
	"m",
);

const lineBreak = (text: string) => (text.includes("\r\n") ? "\r\n" : "\n");
export const block = (eol: string) =>
	[START, ...INSTRUCTIONS.split("\n"), END].join(eol);

/** Where our block is, or null. Any other mention of a marker means we can't tell what is ours. */
export function findBlock(text: string) {
	const starts = text.split("scrubjay:start").length - 1;
	const ends = text.split("scrubjay:end").length - 1;
	if (!starts && !ends) return null;
	const match = BLOCK.exec(text);
	if (starts !== 1 || ends !== 1 || !match)
		throw new UserError(
			`The Scrubjay markers in this file are damaged or doubled, so nothing was changed. Keep one "${START}" line and one "${END}" line after it, or remove both.`,
		);
	const terminator = match[0].match(/\r?\n$/)?.[0] ?? "";
	return {
		from: match.index,
		to: match.index + match[0].length,
		text: match[0].slice(0, match[0].length - terminator.length),
		terminator,
	};
}

/** The file with our block in it. Everything outside the markers stays as it was. */
export function addBlock(text: string) {
	const eol = lineBreak(text);
	const found = findBlock(text);
	if (found)
		return (
			text.slice(0, found.from) +
			block(eol) +
			found.terminator +
			text.slice(found.to)
		);
	if (!text) return block(eol) + eol;
	// A blank line before the block. Whether the file ends in a line break is kept, so removing can restore it.
	return text.endsWith("\n")
		? text + eol + block(eol) + eol
		: text + eol + eol + block(eol);
}

/** The file without our block, undoing addBlock exactly. */
export function removeBlock(text: string) {
	const found = findBlock(text);
	if (!found) return text;
	const eol = lineBreak(text);
	let before = text.slice(0, found.from);
	if (found.terminator) {
		const shorter = before.slice(0, -eol.length);
		if (before.endsWith(eol) && shorter.endsWith("\n")) before = shorter;
	} else if (before.endsWith(eol + eol))
		before = before.slice(0, -2 * eol.length);
	return before + text.slice(found.to);
}
