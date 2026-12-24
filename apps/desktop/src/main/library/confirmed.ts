import { type Describers, type Handlers, UserError } from "../bridge.ts";
import { Conflict, type Library, type Row, type Table } from "./database.ts";
import { MEMORY, walk } from "./reads.ts";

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
	async function still(table: "memories" | "runs", id: string, select: string) {
		const [row] = await library.select(table, { select, id: `eq.${id}` });
		if (row) return row;
		changed();
		throw new UserError("That isn't in your library.");
	}

	/**
	 * What undoing a run would do: items still as it left them, records it skipped
	 * that would wait again, and how many of either have moved on.
	 */
	async function count(run: string) {
		const operations = await walk(
			library,
			"operations",
			{ select: "id,target_type,target_id,to_version", run_id: `eq.${run}` },
			["id"],
			"gt",
		);
		// The version the run last gave each item.
		const left = new Map<string, number>();
		for (const { target_id, to_version } of operations)
			left.set(
				target_id as string,
				Math.max(left.get(target_id as string) ?? 0, to_version as number),
			);
		async function current(type: string, table: Table, select: string) {
			const ids = [
				...new Set(
					operations
						.filter((operation) => operation.target_type === type)
						.map((operation) => operation.target_id),
				),
			];
			const found: Row[] = [];
			// A few at a time, to keep the address short.
			for (let i = 0; i < ids.length; i += 100)
				found.push(
					...(await walk(
						library,
						table,
						{ select, and: `(id.in.(${ids.slice(i, i + 100).join()}))` },
						["id"],
						"gt",
					)),
				);
			return found;
		}
		const items = [
			...(await current("memory", "memories", "id,version")),
			...(await current("note", "notes", "id,version")),
		];
		const records = await current("record", "records", "id,run_id");
		const undone = items.filter(
			(item) => item.version === left.get(`${item.id}`),
		).length;
		// A record a later run took is that run's to decide.
		const skipped = records.filter(
			(record) => record.run_id === null || record.run_id === run,
		).length;
		const kept = items.length - undone + records.length - skipped;
		return { undone, skipped, kept };
	}

	// The version of the other memory each Keep question showed.
	const shown = new Map<string, number>();

	const describe: Describers = {
		"memories.forget": async ({ id, version }) => {
			const memory = await still("memories", id, MEMORY);
			if (memory.version !== version) stale();
			return {
				message: "Forget this memory?",
				detail: `“${plain(memory.statement)}”\n\nIts earlier versions, any wording it replaced and its evidence are deleted too. This can't be undone.`,
				action: "Forget",
			};
		},
		"memories.approve": async ({ id, version }) => {
			const memory = await still(
				"memories",
				id,
				`${MEMORY},replaces,withdraws`,
			);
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
				const other = await still(
					"memories",
					memory.replaces as string,
					MEMORY,
				);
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
		"runs.undo": async ({ id }) => {
			const run = await still("runs", id, "status,started_at");
			if (run.status === "undone") {
				changed();
				throw new UserError("That run is already undone.");
			}
			const { undone, skipped, kept } = await count(id);
			if (!undone && !skipped)
				throw new UserError(
					"Everything that run changed has changed since, so there's nothing to undo.",
				);
			const many = (n: number, one: string) =>
				`${n} ${one}${n === 1 ? "" : "s"}`;
			const effects = [
				undone && `${many(undone, "item")} will be undone.`,
				skipped &&
					`${many(skipped, "skipped conversation")} will be offered again.`,
				kept && `${kept} changed since will be left alone.`,
			]
				.filter(Boolean)
				.join(" ");
			return {
				message: "Undo this routine run?",
				detail: `The run of ${new Date(run.started_at as string).toLocaleString()}. ${effects}`,
				action: "Undo",
			};
		},
	};

	const handlers: Handlers = {
		"memories.forget": async ({ id, version }) => {
			await change("forget_memory", { memory_id: id, version });
			return {};
		},
		"runs.undo": async ({ id }) => {
			await change("undo_run", { run_id: id });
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
