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

/**
 * What to ask the user before a call that needs their confirmation. A handler's describer loads what is at
 * stake; a confirmed call without one is refused.
 */
export type Describers = {
	/** Null when the owner already said yes to this and only the answer was lost. */
	[Name in DesktopCall]?: (
		input: DesktopInput<Name>,
	) => Promise<Question | null>;
};

/** An error whose message is written for the user. */
export class UserError extends Error {}

export type Reply = { ok: true; value: unknown } | { ok: false; error: string };

// A compromised window must not be able to do these alone.
const CONFIRMED: ReadonlySet<DesktopCall> = new Set([
	"connect.approve",
	"memories.forget",
	// Keeping a proposal can turn on an instruction an AI suggested.
	"memories.approve",
	"runs.undo",
	"connect.applyInstructions",
	"sources.importFile",
]);

// These take focus, change what the Mac does or ask a question, so each needs a
// real click or key in the window. So does resuming a source.
const GESTURE: ReadonlySet<DesktopCall> = new Set([
	"app.openWindow",
	"settings.save",
	"sources.chooseImport",
	// A script could otherwise fill the browser with sign-in tabs, or end the
	// sign-in the person is in the middle of.
	"auth.signIn",
	"auth.cancel",
	"auth.signOut",
	// Where the next sign-in goes.
	"server.save",
	"server.forget",
	// Saving overwrites the owner's words. A memory save also puts it in force, and
	// withdrawing a proposal would put it out of the question's reach.
	"memories.save",
	"record.save",
	"memories.withdraw",
	"memories.restore",
	...CONFIRMED,
]);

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
		// Space flips a switch and presses a button. It counts for saving settings
		// for the sign-in buttons, for Keep (which asks anyway), for the memory
		// buttons and for saving a record, and nothing else.
		// Turning a source on uploads its files, so it takes a person too.
		const resumes =
			name === "sources.pause" && !(input.data as { paused: boolean }).paused;
		const space =
			name === "settings.save" ||
			name === "record.save" ||
			["save", "approve", "withdraw", "restore"].some(
				(verb) => name === `memories.${verb}`,
			) ||
			name.startsWith("auth.") ||
			name.startsWith("server.") ||
			resumes;
		if ((GESTURE.has(name) || resumes) && !spendInput?.(space))
			throw new UserError("Not allowed.");
		if (CONFIRMED.has(name)) {
			const ask = options.describe[name] as
				| ((input: unknown) => Promise<Question | null>)
				| undefined;
			if (!ask) throw new UserError("That isn't ready yet.");
			// One question at a time, so a page can't stack them up.
			if (asking) throw new UserError("Answer the open question first.");
			asking = true;
			try {
				const question = await ask(input.data);
				if (question && !(await options.confirm(question)))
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
