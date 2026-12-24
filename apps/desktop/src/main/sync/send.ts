/**
 * Saves what one file held, in calls `import_records` will accept, and works
 * out what need not be sent again. It remembers only what was confirmed, so
 * losing that memory costs a resend and nothing else.
 */
import { createHash } from "node:crypto";
import type { ImportedNote, ImportedRecord, SourceKind } from "@scrubjay/core";
import { z } from "zod";
import { type Library, Rejected, TooSlow } from "../library/database.ts";

type Call = Library["call"];
export class AccountChanged extends Error {}

export const memory = z.object({
	records: z.record(
		z.string(),
		z.object({
			/** Of the record as saved whole; empty while some of it is not. */
			digest: z.string(),
			/** For a long or unfinished record: each message as last saved. */
			parts: z.record(z.string(), z.string()).optional(),
			/** Stored hashes that differ from ours and were accepted. */
			kept: z.record(z.string(), z.string()).optional(),
		}),
	),
	notes: z.string().optional(),
});
export type Memory = z.infer<typeof memory>;
type Sent = Memory["records"][string];

export interface Options {
	/** Whom `call` is signed in as. Memory belongs to one account. */
	account?: () => string;
	/**
	 * The file was only partly read. Its meetings are sent only where nothing is
	 * stored, and not remembered, so that a good read sends them whole.
	 */
	partial?: boolean;
	/** After each confirmed batch, so a lost answer keeps what was saved. */
	keep?: (memory: Memory) => void;
	/** Which file supplied each meeting, shared by all of a source's files. */
	meetings?: {
		from: string;
		/** When this file was written. The newest one wins. */
		at: number;
		held: Record<string, { from: string; at: number }>;
	};
}

type Part = ImportedRecord["parts"][number];

// The function's limits; the bytes leave room for how Postgres writes JSON.
const RECORDS = 100;
const PARTS = 2000;
const MEETING_PARTS = 20_000;
const BYTES = 7_000_000;

// A null character would put text in the database's log; half a pair is not JSON.
const UNSTORABLE = /[\0\p{Surrogate}]/u;
const clean = (text: string) =>
	text.replaceAll("\0", "").replace(/\p{Surrogate}/gu, "\uFFFD");

/** Every string about to leave, cleaned. Ids that would change never get here. */
function scrub(value: unknown): unknown {
	if (typeof value === "string") return clean(value);
	if (Array.isArray(value)) return value.map(scrub);
	if (typeof value !== "object" || value === null) return value;
	return Object.fromEntries(
		Object.entries(value).map(([key, inner]) => [key, scrub(inner)]),
	);
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const digest = (value: unknown) => hash(JSON.stringify(value));
const look = ({ role, speaker, saidAt, text }: Part) =>
	digest([role, speaker, saidAt, text]).slice(0, 16);
const looks = (parts: Part[]) =>
	Object.fromEntries(parts.map((part) => [part.externalId, look(part)]));
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const size = (part: unknown) => bytes(part) + 16;
const own = <T>(of: Record<string, T> | undefined, key: string) =>
	of && Object.hasOwn(of, key) ? of[key] : undefined;

/** One of each message: of two copies, the longer. */
function copies(parts: Part[]) {
	const byId = new Map<string, Part>();
	for (const part of parts) {
		const held = byId.get(part.externalId);
		if (!held || part.text.length >= held.text.length)
			byId.set(part.externalId, part);
	}
	return byId;
}

/**
 * Whether one id names two different messages. Copies of one are alike in role,
 * and each is the longest one's beginning, give or take how it ends.
 */
function conflicting(parts: Part[]) {
	const fullest = copies(parts);
	return parts.some((part) => {
		const best = fullest.get(part.externalId) as Part;
		return (
			part.role !== best.role ||
			!best.text.startsWith(part.text.replace(/[\s.\u2026]+$/, ""))
		);
	});
}

/** A meeting listed twice, as one: a copy sent alone would hide the other's. */
function merged(records: ImportedRecord[]) {
	const meetings = new Map<string, ImportedRecord[]>();
	const out: ImportedRecord[] = [];
	for (const record of records) {
		if (record.kind !== "meeting") out.push(record);
		else
			meetings.set(record.externalId, [
				...(meetings.get(record.externalId) ?? []),
				record,
			]);
	}
	for (const listed of meetings.values()) {
		const [fullest, ...others] = listed.sort(
			(a, b) => b.parts.length - a.parts.length,
		) as [ImportedRecord, ...ImportedRecord[]];
		const all = copies([
			...others.flatMap((record) => record.parts),
			...fullest.parts,
		]);
		const ids = new Set(
			[fullest, ...others].flatMap((r) => r.parts.map((p) => p.externalId)),
		);
		out.push(
			others.length
				? { ...fullest, parts: [...ids].map((id) => all.get(id) as Part) }
				: fullest,
		);
	}
	return out;
}

const fits = (record: ImportedRecord) =>
	record.parts.length <= (record.kind === "meeting" ? MEETING_PARTS : PARTS) &&
	record.parts.reduce((sum, part) => sum + size(part), bytes(record.title)) <=
		BYTES;

/** A long conversation in pieces, in order. */
function pieces(record: ImportedRecord, parts: Part[]) {
	const out: ImportedRecord[] = [];
	let held: Part[] = [];
	let total = 0;
	for (const part of parts) {
		if (held.length === PARTS || total + size(part) > BYTES) {
			out.push({ ...record, parts: held });
			held = [];
			total = 0;
		}
		held.push(part);
		total += size(part);
	}
	// With no part to send, one empty piece still carries the record's fields.
	out.push({ ...record, parts: held });
	return out;
}

/** When a listing begins, so that halves of one chat go in their order. */
const earlier = (a: ImportedRecord, b: ImportedRecord) =>
	Date.parse(a.startedAt) - Date.parse(b.startedAt) ||
	Date.parse(a.parts[0]?.saidAt ?? "") - Date.parse(b.parts[0]?.saidAt ?? "") ||
	0;

/**
 * Fills calls in order. An item too big to share one goes alone, and no call
 * holds two items of one `name`: the database refuses a record listed twice.
 */
function batches<T>(
	items: T[],
	count: (item: T) => number,
	parts: (item: T) => number = () => 0,
	name?: (item: T) => string,
): T[][] {
	const out: T[][] = [];
	let counted = 0;
	let held = 0;
	let total = 0;
	for (const item of items) {
		const length = bytes(item) + parts(item) * 16;
		const last = out.at(-1);
		if (
			last &&
			counted + count(item) <= RECORDS &&
			held + parts(item) <= PARTS &&
			total + length <= BYTES &&
			!(name && last.some((other) => name(other) === name(item)))
		) {
			last.push(item);
			counted += count(item);
			held += parts(item);
			total += length;
		} else {
			out.push([item]);
			counted = count(item);
			held = parts(item);
			total = length;
		}
	}
	return out;
}

type Failure = Rejected | TooSlow;
const failure = (error: unknown): Failure => {
	if (error instanceof Rejected || error instanceof TooSlow) return error;
	throw error;
};
const halves = <T>(all: T[]) => {
	const middle = Math.ceil(all.length / 2);
	return [all.slice(0, middle), all.slice(middle)];
};

/** Sends each batch, halving one that fails until the item at fault is alone. */
async function deliver<T>(
	all: T[][],
	{
		send,
		split = async () => [],
		leaveOut,
		skip = () => false,
	}: {
		send: (batch: T[]) => Promise<void>;
		/** Smaller items in place of one that failed, none, or a truer reason. */
		split?: (item: T, why: Failure) => Promise<T[] | Failure>;
		leaveOut: (item: T, why: Failure) => void;
		skip?: (item: T) => boolean;
	},
) {
	const attempt = async (items: T[]): Promise<void> => {
		const batch = items.filter((item) => !skip(item));
		if (!batch.length) return;
		try {
			await send(batch);
		} catch (error) {
			const why = failure(error);
			if (batch.length > 1)
				for (const half of halves(batch)) await attempt(half);
			else {
				const smaller = await split(batch[0] as T, why);
				if (smaller instanceof Error) leaveOut(batch[0] as T, smaller);
				else if (!smaller.length) leaveOut(batch[0] as T, why);
				else for (const item of smaller) await attempt([item]);
			}
		}
	};
	for (const batch of all) await attempt(batch);
}

/** The parts the database holds, by record, and records it was too slow to say. */
async function stored(call: Call, kind: SourceKind, ids: string[]) {
	const held = new Map<string, Record<string, string>>();
	const unknown = new Set<string>();
	const ask = async (some: string[]): Promise<void> => {
		if (!some.length) return;
		try {
			const rows = (await call("import_state", {
				source_kind: kind,
				external_ids: some,
			})) as { externalId: string; parts: Record<string, string> }[];
			for (const row of rows) held.set(row.externalId, row.parts);
		} catch (error) {
			if (!(error instanceof TooSlow)) throw error;
			if (some.length === 1) unknown.add(some[0] as string);
			else for (const half of halves(some)) await ask(half);
		}
	};
	await ask(ids);
	return { held, unknown };
}

const storableRecord = (record: ImportedRecord) =>
	!UNSTORABLE.test(record.externalId) &&
	!record.parts.some((part) => UNSTORABLE.test(part.externalId));
const storableNote = (note: ImportedNote) =>
	!UNSTORABLE.test(note.externalId) &&
	!UNSTORABLE.test(note.recordExternalId ?? "");

export async function send(
	call: Call,
	kind: SourceKind,
	file: { records: ImportedRecord[]; notes: ImportedNote[] },
	remembered?: Memory,
	{ account, keep = () => {}, meetings, partial }: Options = {},
): Promise<{
	memory: Memory;
	/** Records and notes the database would not take. */
	refused: number;
	/** Records and notes not saved yet: to be tried again. */
	later: number;
	/** Records saved with a message after ones it belongs before. */
	misplaced: number;
	saved: boolean;
}> {
	const owner = account?.();
	const sameAccount = () => {
		if (account && account() !== owner)
			throw new AccountChanged("The account changed.");
	};
	const ask: Call = async (name, args) => {
		sameAccount();
		const out = await call(name, scrub(args) as object);
		sameAccount();
		return out;
	};
	const before = memory.safeParse(remembered).data ?? { records: {} };

	const storable = merged(file.records.filter(storableRecord));
	const notable = file.notes.filter(storableNote);
	let refused =
		file.records.filter((record) => !storableRecord(record)).length +
		file.notes.length -
		notable.length;
	let later = 0;
	const { held, unknown } = await stored(ask, kind, [
		...new Set(storable.map((record) => record.externalId)),
	]);
	later += unknown.size;

	const partly = new Set(
		storable
			.filter((record) => partial && record.kind === "meeting")
			.map((record) => record.externalId),
	);
	/** What may be remembered of `records`: nothing of a partly read meeting. */
	const remember = (records: Memory["records"]) =>
		Object.fromEntries(
			Object.entries(records).filter(([id]) => !partly.has(id)),
		);
	// A meeting that a newer file has supplied is that file's to send.
	const left = new Set(
		storable
			.filter(({ kind, externalId: id }) => {
				// What was read in part could hide what was stored whole.
				if (partly.has(id) && held.has(id)) return true;
				const winner = own(meetings?.held, id);
				return (
					kind === "meeting" &&
					winner &&
					winner.from !== meetings?.from &&
					winner.at > (meetings?.at ?? 0) &&
					held.has(id)
				);
			})
			.map((record) => record.externalId),
	);
	const good = storable.filter(
		({ externalId: id }) => !left.has(id) && !unknown.has(id),
	);
	const claim = (record: ImportedRecord | undefined) => {
		if (!meetings || record?.kind !== "meeting") return;
		if (partly.has(record.externalId)) return;
		const winner = own(meetings.held, record.externalId);
		if (!winner || winner.from === meetings.from || meetings.at >= winner.at)
			// Plain assignment would set the prototype for an id of `__proto__`.
			Object.defineProperty(meetings.held, record.externalId, {
				value: { from: meetings.from, at: meetings.at },
				writable: true,
				enumerable: true,
				configurable: true,
			});
	};

	const done = new Map<string, Sent>();
	const sending = new Map<
		string,
		{ record: ImportedRecord; parts: Part[]; full: Sent; unsent: number }
	>();
	const units: ImportedRecord[] = [];
	const unordered = new Set<string>();

	// A file may list one conversation more than once; meetings are merged above.
	const listings = new Map<string, ImportedRecord[]>();
	for (const record of good)
		listings.set(record.externalId, [
			...(listings.get(record.externalId) ?? []),
			record,
		]);

	for (const [id, listed] of listings) {
		listed.sort(earlier);
		const record = listed[0] as ImportedRecord;
		const all = listed.flatMap((each) => each.parts);
		const now = digest(listed.length > 1 ? listed : record);
		const sent = own(before.records, id);
		const there = held.get(id);
		const ours = copies(all);
		const has = (part: Part) => own(there, part.externalId) !== undefined;
		// Stored differently, and not a version already accepted.
		const stale = (part: Part) => {
			const theirs = own(there, part.externalId);
			const text = ours.get(part.externalId)?.text ?? part.text;
			return (
				theirs !== undefined &&
				theirs !== hash(clean(text)) &&
				theirs !== own(sent?.kept, part.externalId)
			);
		};
		// A meeting's batch replaces it, so parts it has lost must be sent too.
		const extra =
			record.kind === "meeting" &&
			record.parts.length > 0 &&
			Object.keys(there ?? {}).length !== ours.size;
		if (
			there &&
			sent?.digest === now &&
			all.every((part) => has(part) && !stale(part)) &&
			!extra
		) {
			done.set(id, sent);
			claim(record);
			continue;
		}
		const whole = listed.every(fits);
		// A meeting cannot be split: what a batch lacks is taken as gone.
		if (!whole && record.kind === "meeting") {
			refused++;
			continue;
		}
		// The database sees this itself, but not once the pieces are apart.
		if (!whole && listed.some((each) => conflicting(each.parts))) {
			refused++;
			continue;
		}
		if (!whole) {
			// New parts are appended: nothing puts one before those stored.
			const stored = [...ours.values()].map(has);
			if (
				stored.indexOf(false) >= 0 &&
				stored.indexOf(false) < stored.lastIndexOf(true)
			)
				unordered.add(id);
		}
		if (sent?.parts)
			done.set(id, { digest: "", parts: sent.parts, kept: sent.kept });
		const first = units.length;
		for (const each of listed) {
			if (whole) {
				units.push(each);
				continue;
			}
			// One copy of each message, so that no two pieces hold the same one.
			const changed = [...copies(each.parts).values()].filter(
				(part) =>
					// Of a message in two listings, only the fuller copy is compared.
					(listed.length === 1 || ours.get(part.externalId) === part) &&
					(!has(part) ||
						own(sent?.parts, part.externalId) !== look(part) ||
						stale(part)),
			);
			units.push(...pieces(each, changed));
		}
		sending.set(id, {
			record,
			parts: all,
			full: {
				digest: now,
				...(!whole && { parts: looks([...ours.values()]) }),
			},
			unsent: units.length - first,
		});
	}

	// A record the database lacked means its notes may be missing too: they
	// are not remembered as saved until they are confirmed again.
	const lacked = good.some((record) => !held.has(record.externalId));
	const snapshot = (): Memory => ({
		records: remember({ ...before.records, ...Object.fromEntries(done) }),
		...(before.notes && !lacked && { notes: before.notes }),
	});
	const confirmed = new Set<string>();
	const rejected = new Set<string>();
	const slow = new Set<string>();
	/** Records whose own fields the database has taken, apart from any message. */
	const sound = new Set<string>();
	const records = (batch: ImportedRecord[]) =>
		ask("import_records", { source_kind: kind, records: batch, notes: [] });

	await deliver(
		batches(
			units,
			() => 1,
			(record) => record.parts.length,
			(record) => record.externalId,
		),
		{
			async send(batch) {
				await records(batch);
				for (const { externalId: id, parts } of batch) {
					const state = sending.get(id);
					if (!state) continue;
					state.unsent--;
					confirmed.add(id);
					done.set(
						id,
						state.unsent
							? {
									digest: "",
									parts: { ...done.get(id)?.parts, ...looks(parts) },
									kept: done.get(id)?.kept,
								}
							: state.full,
					);
					claim(state.record);
				}
				keep(snapshot());
			},
			// Narrows a failure down to the message at fault. A meeting cannot be split.
			async split(record) {
				const { externalId: id, parts } = record;
				if (record.kind === "meeting" || parts.length < 2) return [];
				// In two calls, the second message of an id would overwrite the first.
				if (new Set(parts.map((part) => part.externalId)).size < parts.length)
					return [];
				// First, whether the fault is in the record itself.
				if (!sound.has(id))
					try {
						await records([{ ...record, parts: [] }]);
						sound.add(id);
					} catch (error) {
						return failure(error);
					}
				const state = sending.get(id);
				if (state) state.unsent++;
				return halves(parts).map((half) => ({ ...record, parts: half }));
			},
			leaveOut(record, why) {
				(why instanceof TooSlow ? slow : rejected).add(record.externalId);
			},
			// What follows a slow message, in this listing or a later one, waits with
			// it to arrive in order.
			skip: (record) => slow.has(record.externalId),
		},
	);
	refused += rejected.size;
	// A chat can have one message refused and others still waiting.
	later += slow.size;

	// What the database holds now, so that a difference it keeps is sent once.
	const after = await stored(ask, kind, [...confirmed]);
	for (const [id, theirs] of after.held) {
		const sent = done.get(id);
		const parts = sending.get(id)?.parts;
		if (!sent || !parts) continue;
		const kept = [...copies(parts)].flatMap(([part, { text }]) => {
			const stored = own(theirs, part);
			return (!sent.parts || own(sent.parts, part)) &&
				stored !== undefined &&
				stored !== hash(clean(text))
				? [[part, stored] as const]
				: [];
		});
		done.set(id, {
			...sent,
			kept: kept.length ? Object.fromEntries(kept) : undefined,
		});
	}
	if (confirmed.size) keep(snapshot());

	// A note's pages go in one call: a later page missing from it counts as gone.
	const paged = new Map<string, ImportedNote[]>();
	for (const note of notable) {
		const owner = note.recordExternalId ?? "";
		// Nor are those of a meeting whose stored state could not be asked.
		if (left.has(owner) || unknown.has(owner)) continue;
		const name = note.externalId.replace(/:\d+$/, "");
		const key = JSON.stringify([note.recordExternalId, name]);
		paged.set(key, [...(paged.get(key) ?? []), note]);
	}
	const all = [...paged.values()];
	const notes = all.length ? digest(all) : undefined;
	let wrote = false;
	let unsaved = 0;
	if (notes && (notes !== before.notes || lacked)) {
		await deliver(
			batches(all, (pages) => pages.length),
			{
				async send(batch) {
					await ask("import_records", {
						source_kind: kind,
						records: [],
						notes: batch.flat(),
					});
					wrote = true;
				},
				leaveOut(_, why) {
					unsaved++;
					if (why instanceof TooSlow) later++;
					else refused++;
				},
			},
		);
	}

	return {
		memory: {
			records: remember(Object.fromEntries(done)),
			...(notes && !unsaved && !partly.size && { notes }),
		},
		refused,
		later,
		misplaced: [...unordered].filter((id) => !rejected.has(id) && !slow.has(id))
			.length,
		saved: confirmed.size > 0 || wrote,
	};
}
