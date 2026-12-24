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
import { type Library, Rejected } from "../../library/database.ts";

type Part = ImportedPart & { position: number; superseded: boolean };
type Stored = Omit<ImportedRecord, "parts"> & { parts: Map<string, Part> };
type Note = ImportedNote & { superseded: boolean };

type Call = Library["call"];

const refuse = (when: boolean) => {
	if (when) throw new Rejected("refused");
};

/** Postgres stores neither a null character nor half of a surrogate pair. */
const unstorable = (value: unknown): boolean =>
	typeof value === "string"
		? value.includes("\0") || /\p{Cs}/u.test(value)
		: typeof value === "object" &&
			value !== null &&
			Object.values(value).some(unstorable);

/** A message as compared, never as stored: one kind of line ending, bare ends. */
const comparable = (text: string) =>
	text
		.replace(/\r\n?/g, "\n")
		.replace(/[ \t\n.…\u00a0]+$/, "")
		.replace(/^[ \t\n…\u00a0]+|[ \t\n…\u00a0]+$/g, "");

/** The copies of each message as one, placed where its first copy was. */
function settle(copies: ImportedPart[]) {
	const byId = new Map<string, ImportedPart[]>();
	for (const copy of copies) {
		byId.set(copy.externalId, [...(byId.get(copy.externalId) ?? []), copy]);
	}
	return [...byId.values()].map((all) => {
		// The fullest first, and of equals the latest.
		const fullest = [...all]
			.reverse()
			.sort((a, b) => comparable(b.text).length - comparable(a.text).length);
		const best = fullest[0] as ImportedPart;
		const whole = comparable(best.text);
		refuse(
			all.some(
				(copy) =>
					copy.role !== best.role || !whole.startsWith(comparable(copy.text)),
			),
		);
		const width = whole.length;
		const speakers = fullest.filter(
			(copy) => comparable(copy.text).length === width,
		);
		const speaker = (
			speakers.find((copy) => copy.speaker) ??
			speakers.find((copy) => copy.speaker !== undefined)
		)?.speaker;
		const latest = [...all].reverse();
		const saidAt = latest.find((copy) => copy.saidAt)?.saidAt;
		const { speaker: _, ...fields } = latest[0] as ImportedPart;
		return {
			...fields,
			text: best.text,
			...(speaker !== undefined && { speaker }),
			...(saidAt && { saidAt }),
		};
	});
}

const latest = (times: (string | undefined)[]) =>
	times
		.filter((time) => time !== undefined)
		.sort((a, b) => Date.parse(b) - Date.parse(a))[0];

/** The length of `value` as Postgres writes it: a space after `:` and `,`. */
function written(value: unknown): number {
	if (typeof value !== "object" || value === null)
		return Buffer.byteLength(JSON.stringify(value));
	const list = Array.isArray(value);
	const items = Object.entries(value).filter(([, item]) => item !== undefined);
	return items.reduce(
		(sum, [key, item]) => sum + written(item) + (list ? 0 : written(key) + 2),
		2 + Math.max(0, items.length - 1) * 2,
	);
}

/** A record listed twice in one call is one record. */
function together(batch: ImportedRecord[]) {
	const byId = new Map<string, ImportedRecord[]>();
	for (const record of batch)
		byId.set(record.externalId, [
			...(byId.get(record.externalId) ?? []),
			record,
		]);
	return [...byId.values()].map((listed): ImportedRecord => {
		if (listed.length === 1) return listed[0] as ImportedRecord;
		// For each field, the last value that says something.
		const fields = Object.fromEntries(
			listed
				.flatMap((record) => Object.entries(record))
				.filter(([, value]) => value !== "" && value !== undefined),
		) as ImportedRecord;
		const endedAt = latest(listed.map((record) => record.endedAt));
		const starts = listed
			.map((record) => record.startedAt)
			.sort((a, b) => Date.parse(a) - Date.parse(b));
		return {
			...fields,
			title: fields.title ?? "",
			startedAt: starts[0] as string,
			...(endedAt && { endedAt }),
			parts: listed.flatMap((record) => record.parts),
		};
	});
}

export function fakeDatabase() {
	const records = new Map<string, Stored>();
	const notes = new Map<string, Note>();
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
		const meeting =
			next.kind === "meeting" && record.kind === "meeting" && parts.length > 0;
		const here = new Set(parts.map((part) => part.externalId));
		const complete =
			meeting || [...record.parts.keys()].every((id) => here.has(id));
		const whole = complete && record.parts.size > 0;
		let last = Math.max(
			-1,
			...[...record.parts.values()].map((part) => part.position),
		);
		const incoming = settle(parts);
		incoming.forEach((part, index) => {
			const old = record.parts.get(part.externalId);
			// A cut-off copy changes neither the words nor who said them.
			const cut =
				!!old &&
				old.text !== part.text &&
				comparable(old.text).startsWith(comparable(part.text));
			const said = () => {
				const speaker =
					old && part.role !== old.role
						? part.speaker
						: part.speaker || (old?.speaker ?? part.speaker);
				const saidAt = part.saidAt ?? old?.saidAt;
				return {
					...part,
					speaker: speaker as string,
					...(saidAt && { saidAt }),
				};
			};
			record.parts.set(part.externalId, {
				...(cut ? old : said()),
				position: complete ? index : (old?.position ?? ++last),
				superseded: false,
			});
		});
		if (meeting) {
			const kept = new Set(incoming.map((part) => part.externalId));
			for (const [id, part] of record.parts)
				if (!kept.has(id)) part.superseded = true;
		}
		if (!had) return;
		const earlier = Date.parse(next.startedAt) - Date.parse(record.startedAt);
		// Also the title of a recording with no speech, stored or sent.
		const silent = record.parts.size === 0 && !parts.length;
		if (
			next.title &&
			(!record.title || earlier < 0 || ((whole || silent) && !earlier))
		)
			record.title = next.title;
		record.kind = next.kind;
		if (record.origin === "main") record.origin = next.origin;
		if (earlier < 0) record.startedAt = next.startedAt;
		const endedAt = latest([record.endedAt, next.endedAt]);
		if (endedAt) record.endedAt = endedAt;
	}

	/** The last copy of a repeated page counts; later pages of a meeting go. */
	function write(kind: string, batch: ImportedNote[]) {
		const latest = new Map(batch.map((note) => [note.externalId, note]));
		const lastPage = new Map<string, number>();
		const page = (id: string) => {
			const [, name = id, number = "1"] = /^(.*):([0-9]+)$/.exec(id) ?? [];
			return { name, number: Number(number) };
		};
		for (const input of latest.values()) {
			const note = importedNote.parse(input);
			refuse(state.poison.has(note.externalId));
			const key = `${kind}/${note.externalId}`;
			const old = notes.get(key);
			// A link stands unless the copy names a record that is stored.
			const named = note.recordExternalId;
			const link =
				named && records.has(`${kind}/${named}`)
					? named
					: (old?.recordExternalId ?? named);
			notes.set(key, {
				...note,
				...(link && { recordExternalId: link }),
				// A blank body replaces nothing.
				body: /[^ \t\r\n\u00a0]/.test(note.body)
					? note.body
					: (old?.body ?? note.body),
				superseded: false,
			});
			const { name, number } = page(note.externalId);
			const set = `${link}/${name}`;
			lastPage.set(set, Math.max(lastPage.get(set) ?? 0, number));
		}
		for (const [key, note] of notes) {
			const { name, number } = page(note.externalId);
			const last = lastPage.get(`${note.recordExternalId}/${name}`);
			const meeting =
				records.get(`${kind}/${note.recordExternalId}`)?.kind === "meeting";
			if (key.startsWith(`${kind}/`) && meeting && last && number > last)
				note.superseded = true;
		}
	}

	const call: Call = async (name, input) => {
		if (state.down) throw new Error("unreachable");
		const args = input as Record<string, unknown>;
		const kind = args.source_kind as string;
		refuse(unstorable(args));
		if (name === "import_state")
			return [...new Set(args.external_ids as string[])].flatMap(
				(externalId) => {
					const record = records.get(`${kind}/${externalId}`);
					if (!record) return [];
					const parts = [...record.parts.values()]
						.filter((part) => !part.superseded)
						.map((part) => [
							part.externalId,
							createHash("sha256").update(part.text).digest("hex"),
						]);
					return [{ externalId, parts: Object.fromEntries(parts) }];
				},
			);
		const batch = args.records as ImportedRecord[];
		const pages = args.notes as ImportedNote[];
		const parts = batch.reduce((sum, record) => sum + record.parts.length, 0);
		const alone = batch.length === 1 && batch[0]?.kind === "meeting";
		refuse(batch.length > 100 || pages.length > 100);
		refuse(parts > (alone ? 20_000 : 2000));
		refuse(written(batch) + written(pages) > 8_000_000);
		// One transaction: nothing of a refused batch stays.
		const before = structuredClone(records);
		const beforeNotes = structuredClone(notes);
		try {
			for (const record of together(batch)) save(kind, record);
			write(kind, pages);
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

	/** A record's current note pages. */
	const pages = (kind: string, id: string) =>
		[...notes]
			.filter(([key]) => key.startsWith(`${kind}/`))
			.map(([, note]) => note)
			.filter((note) => note.recordExternalId === id && !note.superseded)
			.sort((a, b) => (a.externalId < b.externalId ? -1 : 1));

	return { call, calls, records, notes, state, read, pages };
}
