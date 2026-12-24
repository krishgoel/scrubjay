import { type Describers, type Handlers, UserError } from "../bridge.ts";
import { Conflict, type Library } from "./database.ts";
import { MEMORY } from "./reads.ts";

const CHANGED = "It changed since you opened it.";

/**
 * Stored text on one line, as a native question shows it: nothing that can
 * reorder or hide what's around it, and short enough to read.
 */
export function plain(text: unknown) {
	const clean = String(text)
		.replace(/\s+/g, " ")
		// The two joiners stay: Hindi and emoji are written with them.
		.replace(/(?![\u200C\u200D])[\p{Cc}\p{Cf}\p{Cs}]/gu, "");
	const letters = Array.from(clean);
	return letters.length > 300 ? `${letters.slice(0, 300).join("")}…` : clean;
}

/**
 * The changes that ask the owner natively first. `changed` is called once the
 * database has confirmed.
 */
export function confirmed(library: Library, changed: () => void) {
	/** The screen shows an older version, so it is told to load this one. */
	function stale(): never {
		changed();
		throw new UserError(CHANGED);
	}

	async function change(name: string, args: object) {
		try {
			await library.call(name, args);
		} catch (error) {
			if (error instanceof Conflict) stale();
			throw error;
		}
		changed();
	}

	/** The row the question is about. If it's gone, open screens should know. */
	async function still(id: string, select = MEMORY) {
		const [row] = await library.select("memories", {
			select,
			id: `eq.${id}`,
		});
		if (row) return row;
		changed();
		throw new UserError("That isn't in your library.");
	}

	// The version of the other memory each Keep question showed.
	const shown = new Map<string, number>();

	const describe: Describers = {
		"memories.forget": async ({ id, version }) => {
			const memory = await still(id);
			if (memory.version !== version) stale();
			return {
				message: "Forget this memory?",
				detail: `“${plain(memory.statement)}”\n\nIts history and evidence are deleted too. This can't be undone.`,
				action: "Forget",
			};
		},
		"memories.approve": async ({ id, version }) => {
			const memory = await still(id, `${MEMORY},replaces,withdraws`);
			// A lost answer, sent again: it is one version on and already kept.
			if (memory.version === version + 1 && memory.status === "active") {
				changed();
				throw new UserError("That memory is already kept.");
			}
			if (memory.version !== version) stale();
			// Keeping it can also end the memory it was proposed against.
			let effect = "";
			shown.delete(id);
			if (memory.replaces) {
				const other = await still(memory.replaces as string);
				shown.set(id, other.version as number);
				// One already out of force is left as it is.
				if (other.status === "active" || other.status === "proposed") {
					const verb = memory.withdraws ? "withdraws" : "replaces";
					effect = `\n\nKeeping it ${verb} “${plain(other.statement)}”.`;
				}
			}
			return {
				message: "Keep this memory?",
				// An AI suggested it, and it takes effect once kept.
				detail: `“${plain(memory.statement)}”${effect}`,
				action: "Keep",
			};
		},
	};

	const handlers: Handlers = {
		"memories.forget": async ({ id, version }) => {
			await change("forget_memory", { memory_id: id, version });
			return {};
		},
		"memories.approve": async ({ id, version }) => {
			const replaces_version = shown.get(id);
			await change("approve_memory", {
				memory_id: id,
				version,
				...(replaces_version ? { replaces_version } : {}),
			});
			const [memory] = await library.select("memories", {
				select: MEMORY,
				id: `eq.${id}`,
			});
			if (!memory) throw new UserError("That isn't in your library.");
			// The row is unchecked here; the bridge checks it against core.
			return { memory } as never;
		},
	};

	return { handlers, describe };
}
