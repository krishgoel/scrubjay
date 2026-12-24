/**
 * The two import functions as their SQL behaves: what a batch may hold, how parts
 * are ordered, merged and hidden, and which record fields an import replaces.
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

type Part = ImportedPart & {
	position: number;
	/** When it was hidden, counting up; 0 while it is current. */
	hidden: number;
	/** The order it was first stored in. */
	serial: number;
};
/** By message id: the current part, and any hidden ones. */
type Stored = Omit<ImportedRecord, "parts"> & { parts: Map<string, Part[]> };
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

// Spaces, ellipses, and zero-width and direction marks.
const ENDS =
	" \\t\\n\\v\\u00ad\\u2009\\u200a\\u202f\\u2026\\u22ef\\u00a0\\u3000\\u200b-\\u200f\\u2060\\ufeff\\u061c\\u202a-\\u202e\\u2066-\\u2069";
const TRAILING = new RegExp(`[${ENDS}.]+$`, "u");
const BOTH = new RegExp(`^[${ENDS}]+|[${ENDS}]+$`, "gu");

/** A message as compared, never as stored: one kind of line ending, bare ends. */
const comparable = (text: string) =>
	text
		.replace(/\r\n?|[\u2028\u2029]/g, "\n")
		.replace(/\[(\u2026|\.\.\.|\u22ef)\]/g, "\u2026")
		.replace(TRAILING, "")
		.replace(BOTH, "");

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

export function fakeDatabase() {
	const records = new Map<string, Stored>();
	const notes = new Map<string, Note>();
	/** What each `import_records` call held. */
	const calls: { records: number; parts: number; notes: number }[] = [];
	/** Records the database will not take, and whether it can be reached. */
	const state = { down: false, poison: new Set<string>() };

	let clock = 0;
	let serial = 0;
	const stored = (record: Stored) => [...record.parts.values()].flat();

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
		const before = stored(record);
		const whole = complete && before.length > 0;
		let last = Math.max(-1, ...before.map((part) => part.position));
		const incoming = settle(parts);
		const current = (id: string) =>
			record.parts.get(id)?.find((part) => !part.hidden);
		// A meeting line whose words changed is hidden, never overwritten.
		if (meeting)
			for (const part of incoming) {
				const old = current(part.externalId);
				const words = comparable(part.text);
				if (old && words && comparable(old.text) !== words)
					old.hidden = ++clock;
			}
		incoming.forEach((part, index) => {
			const all = record.parts.get(part.externalId) ?? [];
			const words = comparable(part.text);
			// The current part at this id, or else the one hidden last.
			const old = all
				.filter((p) => !p.hidden || !meeting || comparable(p.text) === words)
				.sort(
					(a, b) =>
						Number(!b.hidden) - Number(!a.hidden) ||
						b.hidden - a.hidden ||
						b.serial - a.serial,
				)[0];
			// A blank copy changes neither the words nor who said them, nor
			// does a cut-off one in a conversation.
			const cut =
				!!old &&
				old.text !== part.text &&
				(meeting ? !words : comparable(old.text).startsWith(words));
			const said = () => {
				const renamed =
					old &&
					(part.role !== old.role ||
						(meeting && words !== comparable(old.text)));
				const speaker = renamed
					? part.speaker
					: part.speaker || (old?.speaker ?? part.speaker);
				const saidAt = part.saidAt ?? old?.saidAt;
				return {
					...part,
					speaker: speaker as string,
					...(saidAt && { saidAt }),
				};
			};
			const written: Part = {
				...(cut ? old : said()),
				position: complete ? index : (old?.position ?? ++last),
				hidden: 0,
				serial: old?.serial ?? ++serial,
			};
			record.parts.set(part.externalId, [
				...all.filter((p) => p !== old),
				written,
			]);
		});
		if (meeting)
			for (const part of stored(record))
				if (!part.hidden && !here.has(part.externalId)) part.hidden = ++clock;
		if (!had) return;
		const earlier = Date.parse(next.startedAt) - Date.parse(record.startedAt);
		// Also the title of a recording with no speech, stored or sent.
		const silent = !before.length && !parts.length;
		if (
			next.title &&
			(!record.title ||
				earlier < 0 ||
				((whole || silent) && !earlier) ||
				// A meeting not yet transcribed has only a placeholder for a name.
				(meeting && !before.length))
		)
			record.title = next.title;
		record.kind = next.kind;
		if (record.origin === "main") record.origin = next.origin;
		if (earlier < 0) record.startedAt = next.startedAt;
		const endedAt = latest([record.endedAt, next.endedAt]);
		if (endedAt) record.endedAt = endedAt;
	}

	/** Of a repeated page, the last copy with words; later pages of a meeting go. */
	function write(kind: string, batch: ImportedNote[]) {
		const worded = (note: ImportedNote) => !!comparable(note.body);
		const chosen = new Map<string, ImportedNote>();
		for (const note of batch) {
			const held = chosen.get(note.externalId);
			if (!held || worded(note) || !worded(held))
				chosen.set(note.externalId, note);
		}
		const lastPage = new Map<string, number>();
		const page = (id: string) => {
			const [, name = id, number = "1"] = /^(.*):([0-9]+)$/.exec(id) ?? [];
			return { name, number: Number(number) };
		};
		for (const input of batch.filter((n) => chosen.get(n.externalId) === n)) {
			const note = importedNote.parse(input);
			refuse(state.poison.has(note.externalId));
			const key = `${kind}/${note.externalId}`;
			const old = notes.get(key);
			// A link stands unless the copy names a record that is stored.
			const has = (id?: string) => !!id && records.has(`${kind}/${id}`);
			const named = note.recordExternalId;
			const link =
				has(named) || !has(old?.recordExternalId)
					? (named ?? old?.recordExternalId)
					: old?.recordExternalId;
			notes.set(key, {
				...note,
				...(link && { recordExternalId: link }),
				// A blank body replaces nothing.
				body: worded(note) ? note.body : (old?.body ?? note.body),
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
					const parts = stored(record)
						.filter((part) => !part.hidden)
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
		const ids = batch.map((record) => record.externalId);
		refuse(new Set(ids).size < ids.length);
		// One transaction: nothing of a refused batch stays.
		const before = structuredClone(records);
		const beforeNotes = structuredClone(notes);
		try {
			for (const record of batch) save(kind, record);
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

	const of = (kind: string, id: string) => {
		const record = records.get(`${kind}/${id}`);
		return record ? stored(record) : [];
	};

	/** A record's current parts, in order. */
	const read = (kind: string, id: string) =>
		of(kind, id)
			.filter((part) => !part.hidden)
			.sort((a, b) => a.position - b.position || a.serial - b.serial);

	/** The parts a newer transcript has hidden. */
	const hidden = (kind: string, id: string) =>
		of(kind, id).filter((part) => part.hidden);

	/** A record's current note pages. */
	const pages = (kind: string, id: string) =>
		[...notes]
			.filter(([key]) => key.startsWith(`${kind}/`))
			.map(([, note]) => note)
			.filter((note) => note.recordExternalId === id && !note.superseded)
			.sort((a, b) => (a.externalId < b.externalId ? -1 : 1));

	return { call, calls, records, notes, state, read, hidden, pages };
}
