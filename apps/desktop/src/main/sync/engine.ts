/** One pass over a source: read what changed, save it, remember what was saved. */
import type {
	DesktopEvent,
	DesktopOutput,
	ImportedNote,
	ImportedRecord,
} from "@scrubjay/core";
import { UserError } from "../bridge.ts";
import { type Listing, WATCHED, type Watched } from "./files.ts";
import type { Job } from "./protocol.ts";
import {
	NOT_STARTED,
	type Read,
	STOPPED_ON_FILE,
	TIMED_OUT,
} from "./reader.ts";
import { type Call, type Memory, send } from "./send.ts";
import type { openState, SourceState } from "./state.ts";

const FIRST_GAP = 30_000;
const LONGEST_GAP = 1_800_000;
const LONGEST_FILE_GAP = 21_600_000;
const SAVE_EVERY = 2000;
const MAY_PASS = [TIMED_OUT, STOPPED_ON_FILE, NOT_STARTED];

export interface EngineOptions {
	state: ReturnType<typeof openState>;
	roots: Record<Watched, string>;
	list: (kind: Watched, root: string) => Promise<Listing>;
	read: (job: Omit<Job, "id">) => Promise<Read>;
	call: Call;
	now?: () => number;
	progress?: (event: DesktopEvent<"sync.progress">) => void;
	changed?: () => void;
}

/** Counts only: nothing from a file, not even its name. */
function summary({ files }: SourceState, unreadable: number) {
	const known = Object.values(files);
	const failed = known.filter((file) => file.failed).length;
	const misplaced = known.reduce((sum, file) => sum + file.misplaced, 0);
	const said = [
		failed && `Files with something not saved: ${failed}.`,
		misplaced && `Long conversations with messages out of order: ${misplaced}.`,
		unreadable && `Folders that could not be opened: ${unreadable}.`,
	].filter(Boolean);
	return said.join(" ") || null;
}

export function createEngine({
	state,
	roots,
	list,
	read,
	call,
	now = Date.now,
	progress = () => {},
	changed = () => {},
}: EngineOptions) {
	const running = new Map<Watched, Promise<void>>();
	const waits = new Map<Watched, { gap: number; until: number }>();
	let stopped = false;

	async function pass(kind: Watched, asked: boolean) {
		const source = state.source(kind);
		const halted = () => stopped || source.paused;
		const root = roots[kind];
		const { items, unreadable } = await list(kind, root);
		let count = 0;
		let saved = Date.now();

		for (const { path, stamp } of items) {
			if (halted()) return;
			const known = source.files[path];
			const same = known?.stamp === stamp ? known : undefined;
			const due = same?.retry && now() >= same.retry.at;
			if (same && !due && !(asked && same.failed)) continue;
			const job = { source: kind, root, path };
			let result = await read(job);
			// It may have died while idle, which says nothing about this file.
			if ("error" in result && result.error === STOPPED_ON_FILE && !halted())
				result = await read(job);
			// Stopped while reading: that says nothing about the file.
			if (halted()) return;
			// Zod types an absent field as possibly `undefined`; it is the same.
			const before = (known?.memory ?? { records: {} }) as Memory;
			if ("error" in result) {
				const gap = same?.retry
					? Math.min(same.retry.gap * 2, LONGEST_FILE_GAP)
					: FIRST_GAP;
				source.files[path] = {
					stamp,
					memory: before,
					failed: true,
					misplaced: 0,
					...(MAY_PASS.includes(result.error) && {
						retry: { gap, at: now() + gap },
					}),
				};
			} else {
				const records: ImportedRecord[] = [];
				const notes: ImportedNote[] = [];
				for (const event of result.events) {
					if (event.type === "record") records.push(event.record);
					if (event.type === "note") notes.push(event.note);
				}
				const sent = await send(call, kind, { records, notes }, before);
				source.files[path] = {
					stamp,
					memory: sent.memory,
					failed:
						sent.refused > 0 ||
						result.events.some((event) => event.type === "failed"),
					misplaced: sent.misplaced,
				};
				if (sent.saved) changed();
			}
			progress({ kind, read: ++count, done: false });
			if (Date.now() - saved > SAVE_EVERY) {
				await state.save();
				saved = Date.now();
			}
		}

		// Forget files that are gone, unless a folder hid some.
		if (!unreadable) {
			const there = new Set(items.map((item) => item.path));
			for (const path of Object.keys(source.files))
				if (!there.has(path)) delete source.files[path];
		}
		source.lastSyncedAt = new Date(now()).toISOString();
		source.lastError = summary(source, unreadable);
		progress({ kind, read: count, done: true });
	}

	async function run(kind: Watched, asked: boolean) {
		try {
			await pass(kind, asked);
			waits.delete(kind);
		} catch (error) {
			const gap = Math.min((waits.get(kind)?.gap ?? 0) * 2, LONGEST_GAP);
			waits.set(kind, {
				gap: gap || FIRST_GAP,
				until: now() + (gap || FIRST_GAP),
			});
			state.source(kind).lastError =
				error instanceof UserError
					? error.message
					: "Can't reach your library. Trying again.";
			progress({ kind, read: 0, done: true });
		}
		await state.save();
	}

	return {
		/** `asked` is the owner's "Sync now": it retries failures and skips waits. */
		sync(kind: Watched, { asked = false } = {}): Promise<void> {
			const under = running.get(kind);
			if (under) return under;
			const waiting = !asked && now() < (waits.get(kind)?.until ?? 0);
			if (stopped || state.source(kind).paused || waiting)
				return Promise.resolve();
			const next = run(kind, asked).finally(() => running.delete(kind));
			running.set(kind, next);
			return next;
		},
		async pause(
			kind: DesktopOutput<"sources.list">["sources"][number]["kind"],
			paused: boolean,
		) {
			state.source(kind).paused = paused;
			await state.save();
		},
		sources: (): DesktopOutput<"sources.list">["sources"] =>
			WATCHED.map((kind) => {
				const { paused, lastSyncedAt, lastError } = state.source(kind);
				return { kind, paused, lastSyncedAt, lastError };
			}),
		/** For quitting: nothing more is read or sent. */
		stop() {
			stopped = true;
		},
	};
}
