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

// These take focus, change what the Mac does or ask a question, so each needs a
// real click or key in the window.
const GESTURE: ReadonlySet<DesktopCall> = new Set([
	"app.openWindow",
	"settings.save",
	...CONFIRMED,
]);

// Only for calls whose input says everything. The others need a handler's
// describer that loads what is at stake, and are refused without one.
const describers: Describers = {
	"connect.applyInstructions": async ({ target }) => ({
		message: `Add Scrubjay to your ${target === "codex" ? "Codex" : "Claude Code"} instructions?`,
		detail: "Scrubjay writes its own text into that tool's instruction file.",
		action: "Add",
	}),
};

/** Who is calling, from an IPC event. */
export function senderOf<Frame extends { url: string }>(event: {
	senderFrame: Frame | null;
	sender: { mainFrame: Frame };
}) {
	return {
		url: event.senderFrame?.url ?? "",
		isMainFrame: event.senderFrame === event.sender.mainFrame,
	};
}

export function createBridge(options: {
	handlers: Handlers;
	describe: Describers;
	confirm: (question: Question) => Promise<boolean>;
}) {
	const describe: Describers = { ...describers, ...options.describe };
	let asking = false;

	async function run(
		name: DesktopCall,
		raw: unknown,
		spendInput?: ((space: boolean) => boolean) | undefined,
	): Promise<unknown> {
		const contract = desktopContract[name];
		const input = contract.input.safeParse(raw);
		if (!input.success) throw new UserError("That request wasn't understood.");
		// Each name pairs its handler with its own schemas; TypeScript can't follow that.
		const handler = options.handlers[name] as
			| ((input: unknown) => Promise<unknown>)
			| undefined;
		if (!handler) throw new UserError("That isn't ready yet.");
		// A switch is flipped with Space, which counts for nothing else.
		if (GESTURE.has(name) && !spendInput?.(name === "settings.save"))
			throw new UserError("Not allowed.");
		if (CONFIRMED.has(name)) {
			const ask = describe[name] as
				| ((input: unknown) => Promise<Question>)
				| undefined;
			if (!ask) throw new UserError("That isn't ready yet.");
			// One question at a time, so a page can't stack them up.
			if (asking) throw new UserError("Answer the open question first.");
			asking = true;
			try {
				if (!(await options.confirm(await ask(input.data))))
					throw new UserError("Cancelled.");
			} finally {
				asking = false;
			}
		}
		return contract.output.parse(await handler(input.data));
	}

	return async (
		sender: {
			url: string;
			isMainFrame: boolean;
			spendInput?: ((space: boolean) => boolean) | undefined;
		},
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
			const value = await run(name as DesktopCall, input, sender.spendInput);
			return { ok: true, value };
		} catch (error) {
			if (error instanceof UserError)
				return { ok: false, error: error.message };
			// The name and error class only: a message can carry user content.
			console.error(`${name} failed: ${(error as Error)?.name}`);
			return { ok: false, error: "Something went wrong." };
		}
	};
}
