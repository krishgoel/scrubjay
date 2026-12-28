import { randomUUID } from "node:crypto";
import { desktopContract } from "@scrubjay/core";
import { type Handlers, UserError } from "../bridge.ts";
import { Conflict, type Library, type Row, type Table } from "./database.ts";
import { MEMORY, NOTE } from "./reads.ts";

const CHANGED = "It changed since you opened it.";
/** A save was answered, but what it names isn't there: forgotten since. */
class Gone extends UserError {}
/** What a restore copies from the earlier version. */
const RESTORED = [
	"kind",
	"statement",
	"about",
	"project_id",
	"applies_when",
	"basis",
	"status",
	"valid_from",
];

/** `changed` is called only once the database has confirmed a change. */
export function writes(library: Library, changed: () => void): Handlers {
	// The request id of each save still waiting for an answer, so that saving the
	// same thing again is recognised as the same save.
	const unanswered = new Map<string, string>();
	async function once<Result>(
		name: "memories.save" | "notes.save" | "projects.save" | "record.save",
		input: object,
		work: (requestId: string) => Promise<Result>,
	) {
		const key = JSON.stringify([name, input]);
		const requestId = unanswered.get(key) ?? randomUUID();
		// A project has no version to refuse an old answer by: only its latest save
		// can be repeated.
		if (name === "projects.save")
			for (const other of unanswered.keys())
				if (other.startsWith('["projects.save"')) unanswered.delete(other);
		unanswered.set(key, requestId);
		// The key holds what was typed, so only the latest hundred are kept.
		if (unanswered.size > 100)
			unanswered.delete(unanswered.keys().next().value as string);
		try {
			const result = await work(requestId);
			// An answer the bridge would refuse is no answer: keep the id for a retry.
			desktopContract[name].output.parse(result);
			unanswered.delete(key);
			return result;
		} catch (error) {
			// The database would repeat that answer for good.
			if (error instanceof Gone) unanswered.delete(key);
			throw error;
		}
	}

	async function save(
		name: string,
		input: { version?: number | undefined; [field: string]: unknown },
	) {
		try {
			// Postgres can't store a null character, and logs the text around it.
			const sent = JSON.parse(JSON.stringify(input), (_, value) =>
				typeof value === "string" ? value.replaceAll("\0", "") : value,
			);
			const saved = (await library.call(name, { input: sent })) as {
				id: string;
				version: number;
			};
			changed();
			return saved;
		} catch (error) {
			if (input.version && error instanceof Conflict)
				throw new UserError(CHANGED);
			throw error;
		}
	}

	async function row(table: Table, params: Record<string, string>) {
		const [found] = await library.select(table, params);
		if (!found) throw new Gone("That isn't in your library.");
		return found;
	}
	const memory = (id: string) =>
		row("memories", { select: MEMORY, id: `eq.${id}` });

	/** Whether the change that was refused as stale is the one already made. */
	async function alreadyDone(
		current: Row,
		input: { id: string; version: number; toVersion?: number },
	) {
		if (current.version !== input.version + 1) return false;
		if (input.toVersion === undefined) return current.status === "withdrawn";
		const earlier = await row("memory_versions", {
			select: RESTORED.join(),
			memory_id: `eq.${input.id}`,
			version: `eq.${input.toVersion}`,
		});
		return RESTORED.every((column) => current[column] === earlier[column]);
	}

	async function revise(
		action: "withdraw" | "restore",
		input: { id: string; version: number; toVersion?: number },
	) {
		const { id, version, toVersion } = input;
		const answer = (await library.call("revise_memory", {
			input: { id, version, action, to_version: toVersion },
		})) as { result: string; current: Row };
		if (
			answer.result === "conflict" &&
			!(await alreadyDone(answer.current, input))
		)
			throw new UserError(CHANGED);
		changed();
		return { memory: await memory(id) };
	}

	const handlers = {
		"memories.save": (input) =>
			once("memories.save", input, async (request_id) => {
				const { appliesWhen, validFrom, ...rest } = input;
				const { id } = await save("save_memory", {
					...rest,
					request_id,
					applies_when: appliesWhen,
					valid_from: validFrom,
				});
				return { memory: await memory(id) };
			}),
		"notes.save": (input) =>
			once("notes.save", input, async (request_id) => {
				const { id } = await save("save_note", { ...input, request_id });
				const note = await row("notes", { select: NOTE, id: `eq.${id}` });
				return { note };
			}),
		"projects.save": (input) =>
			once("projects.save", input, async (request_id) => {
				const { id } = await save("save_project", { ...input, request_id });
				return { project: { ...input, id } };
			}),
		"record.save": (input) =>
			once("record.save", input, (request_id) =>
				save("save_record", { ...input, request_id }),
			),
		"memories.withdraw": (input) => revise("withdraw", input),
		"memories.restore": (input) => revise("restore", input),
	} satisfies {
		[Name in keyof Handlers]: (
			input: Parameters<NonNullable<Handlers[Name]>>[0],
		) => unknown;
	};
	// The rows are unchecked here; the bridge checks every answer against core.
	return handlers as unknown as Handlers;
}
