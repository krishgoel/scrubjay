/** One pass over a source: read what changed, save it, remember what was saved. */
import type {
	DesktopEvent,
	DesktopOutput,
	ImportedNote,
	ImportedRecord,
} from "@scrubjay/core";
import { SignedOut } from "../auth/signed-out.ts";
import { UserError } from "../bridge.ts";
import type { Library } from "../library/database.ts";
import { type Listing, WATCHED, type Watched } from "./files.ts";
import { NOT_A_FILE, OUTSIDE } from "./open.ts";
import type { Job } from "./protocol.ts";
import {
	NOT_STARTED,
	type Read,
	STOPPED_ON_FILE,
	TIMED_OUT,
} from "./reader.ts";
import { AccountChanged, send } from "./send.ts";
import type { openState, SourceState } from "./state.ts";

const FIRST_GAP = 30_000;
const LONGEST_GAP = 1_800_000;
const LONGEST_FILE_GAP = 21_600_000;
const SAVE_EVERY = 2000;
const MAY_PASS = [TIMED_OUT, STOPPED_ON_FILE, NOT_STARTED];
const WILL_NOT_PASS = [OUTSIDE, NOT_A_FILE];
const LIST_TIMEOUT = 60_000;
/** This many files failing one after another is not the files' doing. */
const IN_A_ROW = 3;

export interface EngineOptions {
	state: ReturnType<typeof openState>;
	roots: Record<Watched, string[]>;
	list: (kind: Watched, roots: string[]) => Promise<Listing>;
	listTimeoutMs?: number;
	read: (job: Omit<Job, "id">) => Promise<Read>;
	call: Library["call"];
	/** Who `call` is signed in as, if anyone. */
	account: () => string | undefined;
	now?: () => number;
	progress?: (event: DesktopEvent<"sync.progress">) => void;
	changed?: () => void;
}

/** Quitting, a pause or another account ends a pass where it stands. */
class Halted extends Error {}

/** Counts only: nothing from a file, not even its name. */
function summary({ files }: SourceState, unreadable: number) {
	const known = Object.values(files);
	const failed = known.filter((file) => file.failed).length;
	const waiting = known.filter((file) => file.waiting && !file.failed).length;
	const misplaced = known.reduce((sum, file) => sum + file.misplaced, 0);
	const said = [
		failed && `Files with something not saved: ${failed}.`,
		waiting && `Files not saved yet: ${waiting}.`,
		misplaced && `Long conversations with messages out of order: ${misplaced}.`,
		unreadable && `Folders that could not be opened: ${unreadable}.`,
	].filter(Boolean);
	return said.join(" ") || null;
}

export function createEngine({
	state,
	roots,
	list,
	listTimeoutMs = LIST_TIMEOUT,
	read,
	call,
	account,
	now = Date.now,
	progress = () => {},
	changed = () => {},
}: EngineOptions) {
	const running = new Map<Watched, Promise<void>>();
	/** Passes that have found something to read, and so to send. */
	const working = new Set<Watched>();
	/** By account and source: one account's trouble is not another's. */
	const waits = new Map<string, { gap: number; until: number }>();
	/** Sources asked for again while their pass was under way. */
	const wanted = new Set<Watched>();
	/** Being turned on: still off until that has been saved. */
	const enabling = new Set<Watched>();
	let stopped = false;

	/** Listings under way. A stuck disk must not be asked twice over. */
	const listing = new Map<Watched, Promise<Listing>>();
	async function listed(kind: Watched) {
		let under = listing.get(kind);
		if (!under) {
			under = list(kind, roots[kind]).finally(() => listing.delete(kind));
			listing.set(kind, under);
		}
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<never>((_, reject) => {
			timer = setTimeout(
				() => reject(new UserError("Listing these files took too long.")),
				listTimeoutMs,
			);
		});
		try {
			return await Promise.race([under, late]);
		} finally {
			clearTimeout(timer);
		}
	}

	async function pass(who: string, kind: Watched, asked: boolean) {
		const source = state.source(who, kind);
		const goOn = () => {
			if (stopped || source.paused || enabling.has(kind) || account() !== who)
				throw new Halted();
		};
		// Looked at before every call: a long file takes several.
		let answers = 0;
		const ask: Library["call"] = async (name, args) => {
			goOn();
			const out = await call(name, args);
			answers++;
			return out;
		};
		const { items, unreadable } = await listed(kind);
		let count = 0;
		let failures = 0;
		let reached = false;
		let trouble: unknown;
		let saved = Date.now();

		// A thread can run over two files, and what is sent second goes after:
		// conversations go oldest first. Of meetings, the newest comes first.
		const ordered =
			kind === "pocket"
				? items
				: [...items].sort((a, b) => a.modified - b.modified);

		for (const { path, root, stamp, modified } of ordered) {
			goOn();
			const known = source.files[path];
			const same = known?.stamp === stamp ? known : undefined;
			const due = same?.retry && now() >= same.retry.at;
			const again = asked && !same?.refused && (same?.failed || same?.waiting);
			if (same && !due && !again) continue;
			working.add(kind);
			const job = { source: kind, root, path };
			let result = await read(job);
			// It may have died while idle, which says nothing about this file.
			if ("error" in result && result.error === STOPPED_ON_FILE) {
				goOn();
				result = await read(job);
			}
			// Stopped while reading: that says nothing about the file.
			goOn();
			const before = known?.memory ?? { records: {} };
			const gap = same?.retry
				? Math.min(same.retry.gap * 2, LONGEST_FILE_GAP)
				: FIRST_GAP;
			const retry = { gap, at: now() + gap };
			if ("error" in result) {
				source.files[path] = {
					stamp,
					memory: before,
					failed: true,
					waiting: false,
					misplaced: 0,
					...(WILL_NOT_PASS.includes(result.error) && { refused: true }),
					...(MAY_PASS.includes(result.error) && { retry }),
				};
			} else {
				const records: ImportedRecord[] = [];
				const notes: ImportedNote[] = [];
				for (const event of result.events) {
					if (event.type === "record") records.push(event.record);
					if (event.type === "note") notes.push(event.note);
				}
				const partial = result.events.some((event) => event.type === "failed");
				let kept = false;
				let sent: Awaited<ReturnType<typeof send>>;
				const answered = answers;
				try {
					sent = await send(ask, kind, { records, notes }, before, {
						account: () => account() ?? "",
						partial,
						meetings: { from: path, at: modified, held: source.meetings },
						// Without its stamp, so that a pass cut short reads the file again.
						keep(memory) {
							kept = true;
							source.files[path] = {
								stamp: "",
								memory,
								failed: false,
								waiting: true,
								misplaced: 0,
							};
							if (Date.now() - saved <= SAVE_EVERY) return;
							saved = Date.now();
							void state.save().catch(() => {});
						},
					});
					// A file with nothing to send says nothing about the library.
					if (answers > answered) {
						failures = 0;
						reached = true;
					}
				} catch (error) {
					if (
						error instanceof Halted ||
						error instanceof AccountChanged ||
						error instanceof SignedOut ||
						account() !== who
					)
						throw error;
					// One file the database chokes on must not hold back the rest.
					source.files[path] = {
						stamp,
						memory: source.files[path]?.memory ?? before,
						failed: false,
						waiting: true,
						misplaced: 0,
						retry,
					};
					if (kept) changed();
					if (++failures >= IN_A_ROW) throw error;
					trouble = error;
					progress({ kind, read: ++count, done: false });
					continue;
				}
				// A meeting read in part was held back, or has to be sent again.
				const waiting =
					sent.later > 0 ||
					(partial && records.some((record) => record.kind === "meeting"));
				source.files[path] = {
					stamp,
					memory: sent.memory,
					failed: sent.refused > 0 || partial,
					waiting,
					misplaced: sent.misplaced,
					...(waiting && { retry }),
				};
				if (sent.saved) changed();
			}
			progress({ kind, read: ++count, done: false });
			if (Date.now() - saved > SAVE_EVERY) {
				await save();
				saved = Date.now();
			}
		}

		// Nothing got through, so this is the library's trouble: say what it said.
		if (trouble && !reached) throw trouble;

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

	/** A write that fails is this Mac's trouble, not the library's. */
	const save = () =>
		state.save().catch(() => {
			throw new UserError(
				"Couldn't save on this Mac. Check that the disk isn't full.",
			);
		});

	async function run(who: string, kind: Watched, asked: boolean) {
		const key = JSON.stringify([who, kind]);
		try {
			await pass(who, kind, asked);
			await save();
			waits.delete(key);
		} catch (error) {
			// Not errors to show: there is another pass for whoever wants one.
			// A call can also fail because the owner has just signed out.
			const moot =
				error instanceof Halted ||
				error instanceof AccountChanged ||
				account() !== who;
			if (!moot) {
				const gap = Math.min((waits.get(key)?.gap ?? 0) * 2, LONGEST_GAP);
				waits.set(key, {
					gap: gap || FIRST_GAP,
					until: now() + (gap || FIRST_GAP),
				});
				state.source(who, kind).lastError =
					error instanceof UserError
						? error.message
						: "Can't reach your library. Trying again.";
			}
			progress({ kind, read: 0, done: true });
			// Already said, if this is what failed.
			await state.save().catch(() => {});
		}
	}

	/** `asked` is the owner's "Sync now": it retries failures and skips waits. */
	function sync(kind: Watched, { asked = false } = {}): Promise<void> {
		const under = running.get(kind);
		if (under) {
			if (asked) wanted.add(kind);
			return under;
		}
		const who = account();
		const key = JSON.stringify([who, kind]);
		const waiting = !asked && now() < (waits.get(key)?.until ?? 0);
		const off = enabling.has(kind) || (who && state.source(who, kind).paused);
		if (stopped || !who || waiting || off) return Promise.resolve();
		const next = run(who, kind, asked)
			.finally(() => {
				running.delete(kind);
				working.delete(kind);
			})
			.then(() =>
				wanted.delete(kind) ? sync(kind, { asked: true }) : undefined,
			);
		running.set(kind, next);
		return next;
	}

	return {
		sync,
		/** The sources being read or sent now, not those only being looked at. */
		working: () => [...working],
		async pause(
			kind: DesktopOutput<"sources.list">["sources"][number]["kind"],
			paused: boolean,
		) {
			const who = account();
			// Pausing reaches every account; turning on, only the one signed in.
			if (paused) state.pauseAll(kind);
			if (!who) return state.save();
			const source = state.source(who, kind);
			source.paused = paused;
			const watched = kind as Watched;
			if (!paused) enabling.add(watched);
			try {
				await state.save();
			} catch (error) {
				// What could not be saved as on stays off.
				source.paused = true;
				// An earlier write may have put it on the disk as on.
				await state.save().catch(() => {});
				throw error;
			} finally {
				enabling.delete(watched);
			}
		},
		sources(): DesktopOutput<"sources.list">["sources"] {
			const who = account();
			return WATCHED.map((kind) => {
				const { paused, lastSyncedAt, lastError } = who
					? state.source(who, kind)
					: { paused: true, lastSyncedAt: null, lastError: null };
				return { kind, paused, lastSyncedAt, lastError };
			});
		},
		/** For quitting: nothing more is read or sent. */
		stop() {
			stopped = true;
		},
	};
}
