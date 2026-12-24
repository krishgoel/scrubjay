// Connecting AI tools. The window names a tool; main picks the file and writes its own words.
import { type Describers, type Handlers, UserError } from "../bridge.ts";
import {
	FILES,
	read,
	type Snapshot,
	type Target,
	unchanged,
	write,
} from "./files.ts";
import { addBlock, block, findBlock } from "./instructions.ts";

// The old block can hold anything, so it is cut short and stripped of characters that reorder or hide text.
const quoted = (text: string) => {
	const clean = text.replace(/\r/g, "").replace(/(?!\n)[\p{Cc}\p{Cf}]/gu, "?");
	return clean.length > 1500
		? `${clean.slice(0, 1500)}\n[more not shown]`
		: clean;
};

export function createConnect(home: string) {
	// What the window was last shown, and what the open question was about.
	const previews = new Map<Target, Snapshot>();
	let asked: { target: Target; seen: Snapshot } | null = null;

	const handlers: Handlers = {
		"connect.previewInstructions": async ({ target }) => {
			const seen = await read(home, target);
			const after = addBlock(seen.text ?? "");
			previews.set(target, seen);
			return { file: `~/${FILES[target]}`, before: seen.text ?? "", after };
		},
		"connect.applyInstructions": async ({ target }) => {
			const approved = asked;
			asked = null;
			if (approved?.target !== target)
				throw new UserError("Look at the change first.");
			await write(
				home,
				target,
				approved.seen,
				addBlock(approved.seen.text ?? ""),
			);
			previews.delete(target);
			return {};
		},
	};

	const describe: Describers = {
		"connect.applyInstructions": async ({ target }) => {
			asked = null;
			const seen = previews.get(target);
			if (!seen) throw new UserError("Look at the change first.");
			await unchanged(home, target, seen);
			const text = seen.text ?? "";
			if (addBlock(text) === text)
				throw new UserError("Scrubjay's instructions are already there.");
			const old = findBlock(text);
			const file = `~/${FILES[target]}`;
			const where =
				seen.shown === file ? file : `${file}, a link to ${quoted(seen.shown)}`;
			const change = old
				? `This is removed:\n\n${quoted(old.text)}\n\nThis takes its place:`
				: "This is added at the end:";
			asked = { target, seen };
			return {
				message: `Add Scrubjay to your ${target === "codex" ? "Codex" : "Claude Code"} instructions?`,
				detail: `File: ${where}\n\n${change}\n\n${block("\n")}`,
				action: old ? "Update" : "Add",
			};
		},
	};

	return { handlers, describe };
}
