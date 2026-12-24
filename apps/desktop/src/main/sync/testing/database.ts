/**
 * The two import functions as their SQL behaves: the batch limits, how parts are
 * ordered, merged and superseded, and which record fields an import replaces.
 */
import { createHash } from "node:crypto";
import {
	type ImportedNote,
	type ImportedPart,
	type ImportedRecord,
	importedNote,
	importedRecord,
} from "@scrubjay/core";
import { type Call, Rejected } from "../send.ts";

type Part = ImportedPart & { position: number; superseded: boolean };
type Stored = Omit<ImportedRecord, "parts"> & { parts: Map<string, Part> };

const refuse = (when: boolean) => {
	if (when) throw new Rejected("refused");
};

export function fakeDatabase() {
	const records = new Map<string, Stored>();
	const notes = new Map<string, ImportedNote>();
	/** What each `import_records` call held. */
	const calls: { records: number; parts: number; notes: number }[] = [];
	/** Records the database will not take, and whether it can be reached. */
	const state = { down: false, poison: new Set<string>() };

	function save(kind: string, input: unknown) {
		const next = importedRecord.parse(input);
		refuse(state.poison.has(next.externalId));
		const key = `${kind}/${next.externalId}`;
		const had = records.get(key);
		const { parts, ...fields } = next;
		const record: Stored = had ?? { ...fields, parts: new Map() };
		records.set(key, record);
		const meeting = next.kind === "meeting" && parts.length > 0;
		const incoming = new Map(parts.map((part) => [part.externalId, part]));
		const complete =
			meeting || [...record.parts.keys()].every((id) => incoming.has(id));
		const whole = complete && record.parts.size > 0;
		let last = Math.max(
			-1,
			...[...record.parts.values()].map((p) => p.position),
		);
		parts.forEach((part, index) => {
			const old = record.parts.get(part.externalId);
			record.parts.set(part.externalId, {
				...old,
				...part,
				// Sent only its beginning, the database keeps what it has.
				text: old?.text.startsWith(part.text) ? old.text : part.text,
				position: complete ? index : (old?.position ?? ++last),
				superseded: false,
			});
		});
		if (meeting)
			for (const [id, part] of record.parts)
				if (!incoming.has(id)) part.superseded = true;
		if (!had) return;
		const earlier = Date.parse(next.startedAt) - Date.parse(record.startedAt);
		if (next.title && (!record.title || earlier < 0 || (whole && !earlier)))
			record.title = next.title;
		if (record.origin === "main") record.origin = next.origin;
		if (earlier < 0) record.startedAt = next.startedAt;
	}

	const call: Call = async (name, args) => {
		if (state.down) throw new Error("unreachable");
		const kind = args.source_kind as string;
		if (name === "import_state")
			return (args.external_ids as string[]).flatMap((externalId) => {
				const record = records.get(`${kind}/${externalId}`);
				if (!record) return [];
				const parts = [...record.parts.values()]
					.filter((part) => !part.superseded)
					.map((part) => [
						part.externalId,
						createHash("sha256").update(part.text).digest("hex"),
					]);
				return [{ externalId, parts: Object.fromEntries(parts) }];
			});
		const batch = args.records as ImportedRecord[];
		const pages = args.notes as ImportedNote[];
		const parts = batch.reduce((sum, record) => sum + record.parts.length, 0);
		const alone = batch.length === 1 && batch[0]?.kind === "meeting";
		refuse(batch.length > 100 || pages.length > 100);
		refuse(parts > (alone ? 20_000 : 2000));
		refuse(Buffer.byteLength(JSON.stringify([batch, pages])) > 8_000_000);
		// One transaction: nothing of a refused batch stays.
		const before = structuredClone(records);
		const beforeNotes = new Map(notes);
		try {
			for (const record of batch) save(kind, record);
			for (const note of pages) {
				refuse(state.poison.has(note.externalId));
				notes.set(`${kind}/${note.externalId}`, importedNote.parse(note));
			}
		} catch (error) {
			records.clear();
			for (const [key, record] of before) records.set(key, record);
			notes.clear();
			for (const [key, note] of beforeNotes) notes.set(key, note);
			throw error;
		}
		calls.push({ records: batch.length, parts, notes: pages.length });
		return {};
	};

	/** A record's current parts, in order. */
	const read = (kind: string, id: string) =>
		[...(records.get(`${kind}/${id}`)?.parts.values() ?? [])]
			.filter((part) => !part.superseded)
			.sort((a, b) => a.position - b.position);

	return { call, calls, records, notes, state, read };
}
