/**
 * Saves what one file held, in calls `import_records` will accept, and works
 * out what need not be sent again. It remembers only what was confirmed, so
 * losing that memory costs a resend and nothing else.
 */
import { createHash } from "node:crypto";
import type { ImportedNote, ImportedRecord, SourceKind } from "@scrubjay/core";

export type Call = (
	name: "import_records" | "import_state",
	args: Record<string, unknown>,
) => Promise<unknown>;

/**
 * The database answered and refused. Any other error from `call` means it could
 * not be reached, and nothing is wrong with what was sent.
 */
export class Rejected extends Error {}

export interface Sent {
	/**
	 * Of the whole record as last saved. While it stands the record is not sent
	 * again, even if the database keeps a longer text than ours.
	 */
	digest: string;
	/** Per part, for a record too long to resend whole. */
	parts?: Record<string, string>;
}
export interface Memory {
	records: Record<string, Sent>;
	notes?: string;
}

// The function's limits; the bytes leave room for how Postgres writes JSON.
const RECORDS = 100;
const PARTS = 2000;
const MEETING_PARTS = 20_000;
const BYTES = 7_000_000;

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const digest = (value: unknown) => hash(JSON.stringify(value));
const look = ({
	role,
	speaker,
	saidAt,
	text,
}: ImportedRecord["parts"][number]) =>
	digest([role, speaker, saidAt, text]).slice(0, 16);
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const size = (part: unknown) => bytes(part) + 16;

const fits = (record: ImportedRecord) =>
	record.parts.length <= (record.kind === "meeting" ? MEETING_PARTS : PARTS) &&
	record.parts.reduce((sum, part) => sum + size(part), bytes(record.title)) <=
		BYTES;

/** A long conversation in pieces, in order. */
function pieces(record: ImportedRecord, parts: ImportedRecord["parts"]) {
	const out: ImportedRecord[] = [];
	let held: ImportedRecord["parts"] = [];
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

/** Fills calls in order. An item too big to share one goes alone. */
function batches<T>(items: T[], parts: (item: T) => number): T[][] {
	const out: T[][] = [];
	let held = 0;
	let total = 0;
	for (const item of items) {
		const length = bytes(item) + parts(item) * 16;
		const last = out.at(-1);
		if (
			last &&
			last.length < RECORDS &&
			held + parts(item) <= PARTS &&
			total + length <= BYTES
		) {
			last.push(item);
			held += parts(item);
			total += length;
		} else {
			out.push([item]);
			held = parts(item);
			total = length;
		}
	}
	return out;
}

/** Sends each batch, and a refused one again item by item. */
async function deliver<T>(
	all: T[][],
	send: (batch: T[]) => Promise<unknown>,
	refuse: (item: T) => void,
	skip: (item: T) => boolean = () => false,
): Promise<void> {
	const attempt = async (items: T[]): Promise<void> => {
		const batch = items.filter((item) => !skip(item));
		if (!batch.length) return;
		try {
			await send(batch);
		} catch (error) {
			if (!(error instanceof Rejected)) throw error;
			if (batch.length === 1) refuse(batch[0] as T);
			else for (const item of batch) await attempt([item]);
		}
	};
	for (const batch of all) await attempt(batch);
}

/** The parts the database holds, by record. */
async function stored(call: Call, kind: SourceKind, ids: string[]) {
	if (!ids.length) return new Map<string, Record<string, string>>();
	const rows = (await call("import_state", {
		source_kind: kind,
		external_ids: ids,
	})) as { externalId: string; parts: Record<string, string> }[];
	return new Map(rows.map((row) => [row.externalId, row.parts]));
}

export async function send(
	call: Call,
	kind: SourceKind,
	file: { records: ImportedRecord[]; notes: ImportedNote[] },
	before: Memory = { records: {} },
): Promise<{
	memory: Memory;
	/** Records and notes the database would not take. */
	refused: number;
	/** Records saved with a message after ones it belongs before. */
	misplaced: number;
	saved: boolean;
}> {
	const held = await stored(
		call,
		kind,
		file.records.map((record) => record.externalId),
	);
	const memory: Memory = { records: {} };
	const sending = new Map<string, Sent>();
	const units: ImportedRecord[] = [];
	let refused = 0;
	const unordered = new Set<string>();

	for (const record of file.records) {
		const id = record.externalId;
		const now = digest(record);
		const sent = before.records[id];
		const there = held.get(id);
		const has = (part: ImportedRecord["parts"][number]) =>
			there?.[part.externalId] !== undefined;
		// A meeting's batch replaces it, so parts it has lost must be sent too.
		const extra =
			record.kind === "meeting" &&
			record.parts.length > 0 &&
			Object.keys(there ?? {}).length !== record.parts.length;
		if (there && sent?.digest === now && record.parts.every(has) && !extra) {
			memory.records[id] = sent;
			continue;
		}
		const whole = fits(record);
		// A meeting cannot be split: what a batch lacks is taken as gone.
		if (!whole && record.kind === "meeting") {
			refused++;
			continue;
		}
		sending.set(id, {
			digest: now,
			...(!whole && {
				parts: Object.fromEntries(
					record.parts.map((part) => [part.externalId, look(part)]),
				),
			}),
		});
		if (whole) units.push(record);
		else {
			// New parts are appended: nothing puts one before those stored.
			const stored = record.parts.map(has);
			if (
				stored.indexOf(false) >= 0 &&
				stored.indexOf(false) < stored.lastIndexOf(true)
			)
				unordered.add(id);
			const changed = record.parts.filter(
				(part) => !has(part) || sent?.parts?.[part.externalId] !== look(part),
			);
			units.push(...pieces(record, changed));
		}
	}

	const failed = new Set<string>();
	await deliver(
		batches(units, (record) => record.parts.length),
		(records) =>
			call("import_records", { source_kind: kind, records, notes: [] }),
		(record) => failed.add(record.externalId),
		// Once a piece is refused, sending later ones would misorder the rest.
		(record) => failed.has(record.externalId),
	);
	refused += failed.size;
	for (const [id, sent] of sending)
		if (!failed.has(id)) memory.records[id] = sent;

	const notes = file.notes.length ? digest(file.notes) : undefined;
	let unsaved = 0;
	if (notes && notes !== before.notes) {
		await deliver(
			batches(file.notes, () => 0),
			(batch) =>
				call("import_records", {
					source_kind: kind,
					records: [],
					notes: batch,
				}),
			() => unsaved++,
		);
	}
	if (notes && !unsaved) memory.notes = notes;

	return {
		memory,
		refused: refused + unsaved,
		misplaced: [...unordered].filter((id) => !failed.has(id)).length,
		saved: units.length > 0 || (!!notes && notes !== before.notes),
	};
}
