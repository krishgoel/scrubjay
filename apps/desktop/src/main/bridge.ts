import {
	type DesktopCall,
	type DesktopInput,
	type DesktopOutput,
	desktopContract,
} from "@scrubjay/core";
import { isAppUrl } from "./urls.ts";

/** What main does for each call. A lane adds its own; the rest answer "not ready". */
export type Handlers = {
	[Name in DesktopCall]?: (
		input: DesktopInput<Name>,
	) => Promise<DesktopOutput<Name>>;
};

export type Question = { message: string; detail: string; action: string };

/** What to ask the user before a call that needs their confirmation. */
export type Describers = {
	[Name in DesktopCall]?: (input: DesktopInput<Name>) => Promise<Question>;
};

/** An error whose message is written for the user. */
export class UserError extends Error {}

export type Reply = { ok: true; value: unknown } | { ok: false; error: string };

// A compromised window must not be able to do these alone.
const CONFIRMED: ReadonlySet<DesktopCall> = new Set([
	"connect.approve",
	"memories.forget",
	"connect.applyInstructions",
]);

const describers: Describers = {
	"memories.forget": async () => ({
		message: "Forget this memory?",
		detail: "Its text and history are erased. This can't be undone.",
		action: "Forget",
	}),
	"connect.applyInstructions": async ({ target }) => ({
		message: `Add Scrubjay to your ${target === "codex" ? "Codex" : "Claude Code"} instructions?`,
		detail: "Scrubjay writes its own text into that tool's instruction file.",
		action: "Add",
	}),
};

export function createBridge(options: {
	handlers: Handlers;
	describe: Describers;
	confirm: (question: Question) => Promise<boolean>;
}) {
	const describe: Describers = { ...describers, ...options.describe };

	async function run(name: DesktopCall, raw: unknown): Promise<unknown> {
		const contract = desktopContract[name];
		const input = contract.input.safeParse(raw);
		if (!input.success) throw new UserError("That request wasn't understood.");
		// Each name pairs its handler with its own schemas; TypeScript can't follow that.
		const handler = options.handlers[name] as
			| ((input: unknown) => Promise<unknown>)
			| undefined;
		if (!handler) throw new UserError("That isn't ready yet.");
		if (CONFIRMED.has(name)) {
			const ask = describe[name] as
				| ((input: unknown) => Promise<Question>)
				| undefined;
			if (!ask) throw new UserError("That isn't ready yet.");
			if (!(await options.confirm(await ask(input.data))))
				throw new UserError("Cancelled.");
		}
		return contract.output.parse(await handler(input.data));
	}

	return async (
		sender: { url: string; isMainFrame: boolean },
		name: unknown,
		input: unknown,
	): Promise<Reply> => {
		if (
			!sender.isMainFrame ||
			!isAppUrl(sender.url) ||
			typeof name !== "string" ||
			!Object.hasOwn(desktopContract, name)
		)
			return { ok: false, error: "Not allowed." };
		try {
			return { ok: true, value: await run(name as DesktopCall, input) };
		} catch (error) {
			if (error instanceof UserError)
				return { ok: false, error: error.message };
			// The name and error class only: a message can carry user content.
			console.error(`${name} failed: ${(error as Error)?.name}`);
			return { ok: false, error: "Something went wrong." };
		}
	};
}
