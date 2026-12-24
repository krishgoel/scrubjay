/**
 * The fake against the real functions, over a few hundred random histories.
 * Skipped unless `SCRUBJAY_TEST_DB` points at a local database with the
 * migrations applied. It adds one invented user and the rows it imports.
 *
 * To run it, with Docker, from the repository's root:
 *   bunx supabase start
 *   SCRUBJAY_TEST_DB=postgresql://postgres:postgres@127.0.0.1:55322/postgres \
 *     bun test ./apps/desktop/src/main/sync/database.sql.test.ts
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { SQL } from "bun";
import { type Library, Rejected } from "../library/database.ts";
import { fakeDatabase } from "./testing/database.ts";

const url = process.env.SCRUBJAY_TEST_DB;
// Nothing but this machine: the test writes to whatever it is given.
const local = url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname);
const owner = crypto.randomUUID();
let sql: SQL;

beforeAll(async () => {
	if (!local) return;
	sql = new SQL(url);
	await sql`insert into auth.users (id) values (${owner})`;
});
afterAll(async () => {
	if (!local) return;
	await sql`delete from auth.users where id = ${owner}`;
	await sql.end();
});

/** `run` as the signed-in owner. */
const signedIn = <T>(run: (tx: SQL) => Promise<T>) =>
	sql.begin(async (tx) => {
		const claims = JSON.stringify({ sub: owner, role: "authenticated" });
		await tx`select set_config('request.jwt.claims', ${claims}, true)`;
		await tx`set local role authenticated`;
		return run(tx);
	}) as Promise<T>;

const json = (value: unknown) => JSON.stringify(value);
const real: Library["call"] = async (name, input) => {
	const args = input as Record<string, unknown>;
	try {
		return await signedIn(async (tx) => {
			const [row] =
				name === "import_records"
					? await tx`select public.import_records(${args.source_kind as string},
						${json(args.records)}::text::jsonb, ${json(args.notes)}::text::jsonb) as out`
					: await tx`select public.import_state(${args.source_kind as string}, array(
						select jsonb_array_elements_text(${json(args.external_ids)}::text::jsonb))) as out`;
			return row.out;
		});
	} catch (error) {
		const state = String((error as { errno?: unknown }).errno);
		if (/^(PT400|22...|23...|54...)$/.test(state)) throw new Rejected(state);
		throw error;
	}
};

/** What the owner would see of one record. */
async function seen(id: string) {
	const [record] = await signedIn(
		(
			tx,
		) => tx`select id, title, origin, to_char(started_at at time zone 'UTC', 'HH24') as hour,
			to_char(ended_at at time zone 'UTC', 'HH24') as ended
			from public.records where external_id = ${id}`,
	);
	if (!record) return null;
	const parts = await signedIn(
		(tx) => tx`select external_id, role, speaker, text,
				to_char(said_at at time zone 'UTC', 'HH24') as hour
			from public.parts where record_id = ${record.id} and superseded_at is null
			order by position, id`,
	);
	const hidden = await signedIn(
		(tx) => tx`select external_id, text from public.parts
			where record_id = ${record.id} and superseded_at is not null`,
	);
	const notes = await signedIn(
		(tx) => tx`select external_id, body from public.notes
			where record_id = ${record.id} and superseded_at is null order by external_id`,
	);
	return {
		title: record.title,
		origin: record.origin,
		hour: record.hour,
		ended: record.ended,
		parts: parts.map((p: Record<string, unknown>) => [
			p.external_id,
			p.role,
			p.speaker,
			p.hour,
			p.text,
		]),
		hidden: hidden
			.map((p: Record<string, unknown>) => json([p.external_id, p.text]))
			.sort(),
		notes: notes.map((n: Record<string, unknown>) => [n.external_id, n.body]),
	};
}

/** The same view of the fake. */
function faked(db: ReturnType<typeof fakeDatabase>, id: string) {
	const record = db.records.get(`codex/${id}`);
	if (!record) return null;
	const hour = (at?: string) =>
		at ? new Date(at).toISOString().slice(11, 13) : null;
	return {
		title: record.title,
		origin: record.origin,
		hour: hour(record.startedAt),
		ended: hour(record.endedAt),
		parts: db
			.read("codex", id)
			.map((p) => [
				p.externalId,
				p.role,
				p.speaker ?? null,
				hour(p.saidAt),
				p.text,
			]),
		hidden: db
			.hidden("codex", id)
			.map((p) => json([p.externalId, p.text]))
			.sort(),
		notes: db.pages("codex", id).map((n) => [n.externalId, n.body]),
	};
}

/** Seeded, so a failure names a history that can be run again. */
function random(seed: number) {
	let state = seed;
	const below = (n: number) => {
		state = (state * 48271) % 2147483647;
		return state % n;
	};
	return {
		below,
		pick: <T>(from: T[]) => from[below(from.length)] as T,
		chance: (of: number) => below(of) === 0,
	};
}

const TEXTS = [
	"one",
	"one two",
	"one two ",
	"one two three",
	"two",
	"",
	"  ",
	"one.",
	"one\u2026",
	"\u00a0one",
	"one\r\ntwo",
	"one\ntwo three",
	"one [...]",
	"one [\u2026] two",
	"one\u200b",
	"\u200e",
	"one\u2028two",
	"one\u00ad",
	"\u202fone",
	"one\u000b",
];
const at = (hour: number) => `2026-03-01T0${hour}:00:00Z`;
/** The same clock written two hours east: an earlier moment, a later string. */
const east = (hour: number) => `2026-03-01T0${hour + 2}:00:00+02:00`;

function history(seed: number) {
	const { below, pick, chance } = random(seed);
	const id = `r${seed}`;
	const kind = pick(["meeting", "conversation"]);
	const part = () => ({
		externalId: `p${below(5)}`,
		role: pick(["user", "assistant"]),
		text: pick(TEXTS),
		...(chance(2) && { speaker: pick(["Sam", "", "Ana"]) }),
		...(chance(2) && { saidAt: pick([at, east])(1 + below(4)) }),
	});
	const record = () => {
		const unique = new Map(
			Array.from({ length: pick([0, 0, 1, 2, 3, 4]) }, part).map((p) => [
				p.externalId,
				p,
			]),
		);
		const parts = [...unique.values()];
		// Now and then a message is listed twice.
		if (parts.length && chance(6))
			parts.push({ ...part(), externalId: parts[0]?.externalId ?? "p0" });
		return {
			externalId: id,
			// A file may come to call its record the other kind.
			kind: chance(8) ? pick(["meeting", "conversation"]) : kind,
			title: pick(["T1", "T2", ""]),
			startedAt: pick([at(7), at(8), east(6), east(7)]),
			...(chance(2) && { endedAt: pick([at, east])(1 + below(4)) }),
			origin: pick(["main", "routine", "meeting"]),
			parts,
		};
	};
	const pages = () =>
		Array.from({ length: below(5) }, (_, n) => (n === 4 ? 0 : n)).map((i) => ({
			externalId: `${id}:notes${i ? `:${i + 1}` : ""}`,
			kind: "note",
			title: "Notes",
			body: pick(["a", "b", "", " \n", "\u200b", "..."]),
			// The first names it; a later copy may not.
			...((i === 0 || !chance(4)) && { recordExternalId: id }),
			writtenAt: at(9),
		}));
	const notes = () => {
		const listed = pages();
		// Now and then a page is listed twice.
		if (listed[0] && chance(3))
			listed.push({ ...listed[0], body: pick(["a", "b", "c", ""]) });
		return listed;
	};
	return {
		id,
		steps: Array.from({ length: 4 }, () => ({
			source_kind: "codex",
			// And now and then a record is listed twice in one batch.
			records: chance(8) ? [record(), record()] : [record()],
			notes: chance(3) ? notes() : [],
		})),
	};
}

const outcome = async (
	call: Library["call"],
	step: Record<string, unknown>,
) => {
	try {
		await call("import_records", structuredClone(step));
		return "saved";
	} catch (error) {
		if (error instanceof Rejected) return "refused";
		throw error;
	}
};

const state = async (call: Library["call"], ids: string[]) => {
	try {
		const rows = (await call("import_state", {
			source_kind: "codex",
			external_ids: ids,
		})) as { externalId: string; parts: Record<string, string> }[];
		return rows.map((row) => [
			row.externalId,
			Object.entries(row.parts).sort(),
		]);
	} catch (error) {
		if (error instanceof Rejected) return "refused";
		throw error;
	}
};

test.skipIf(!local)(
	"the fake saves, refuses and shows what the database does",
	async () => {
		const db = fakeDatabase();
		const differences: unknown[] = [];
		const base = Math.floor(Math.random() * 1_000_000) * 1000;
		// The same histories every time, and new ones: each difference names its seed.
		const seeds = [1000, base].flatMap((from) =>
			Array.from({ length: 400 }, (_, n) => from + n + 1),
		);
		for (const seed of seeds) {
			if (differences.length >= 6) break;
			const { id, steps } = history(seed);
			const done: unknown[] = [];
			for (const step of steps) {
				done.push(step);
				const theirs = [
					await outcome(real, step),
					await seen(id),
					await state(real, [id]),
				];
				const ours = [
					await outcome(db.call, step),
					faked(db, id),
					await state(db.call, [id]),
				];
				if (json(theirs) === json(ours)) continue;
				differences.push({ seed, done, theirs, ours });
				break;
			}
		}
		expect(differences).toEqual([]);
		// Each side of the size limit, as Postgres writes the batch.
		for (const length of [3900, 3950]) {
			const parts = Array.from({ length: 2000 }, (_, n) => ({
				externalId: `p${n}`,
				role: "user",
				text: "x".repeat(length),
			}));
			const big = {
				source_kind: "codex",
				records: [
					{
						...history(1).steps[0]?.records[0],
						externalId: `big${base}-${length}`,
						parts,
					},
				],
				notes: [],
			};
			expect(await outcome(db.call, big)).toBe(await outcome(real, big));
		}
		for (const ids of [["a\0b"], ["a\ud800"]])
			expect(await state(db.call, ids)).toEqual(await state(real, ids));
	},
	240_000,
);
