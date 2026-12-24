// Connecting AI tools. The window names a tool; main picks the file and writes its own words.
import { type Describers, type Handlers, UserError } from "../bridge.ts";
import {
	FILES,
	read,
	type Snapshot,
	type Target,
	unchanged,
	warning,
	write,
} from "./files.ts";
import { addBlock, block, findBlock } from "./instructions.ts";

// Nothing in the question may hide, reorder or add lines to what surrounds it. It is never cut short: a block
// too long to show whole is refused before this.
const visible = (text: string) =>
	text.replace(/\r/g, "").replace(/(?!\n)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?");
const oneLine = (text: string) => visible(text).replaceAll("\n", "?");

export function createConnect(home: string) {
	// What the window was last shown, and what the open question was about.
	const previews = new Map<Target, Snapshot>();
	let asked: { target: Target; seen: Snapshot } | null = null;

	const handlers: Handlers = {
		"connect.previewInstructions": async ({ target }) => {
			const seen = await read(home, target);
			const after = addBlock(seen.text ?? "");
			previews.set(target, seen);
			const file = `~/${FILES[target]}${await warning(home, target)}`;
			return { file, before: seen.text ?? "", after };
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
				seen.shown === file
					? file
					: `${file}, a link to ${oneLine(seen.shown)}`;
			const change = old
				? `This is removed:\n\n${visible(old.text)}\n\nThis takes its place:`
				: "This is added at the end:";
			asked = { target, seen };
			return {
				message: `Add Scrubjay to your ${target === "codex" ? "Codex" : "Claude Code"} instructions?`,
				detail: `File: ${where}${await warning(home, target)}\n\n${change}\n\n${block("\n")}`,
				action: old ? "Update" : "Add",
			};
		},
	};

	return { handlers, describe };
}
