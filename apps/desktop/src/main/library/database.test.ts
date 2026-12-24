import { expect, test } from "bun:test";
import { SignedOut } from "../auth/signed-out.ts";
import { UserError } from "../bridge.ts";
import { database, Rejected, type Table } from "./database.ts";
import { fakePostgrest, type Tables } from "./fake.ts";

// Out of key order, so an order that isn't asked for would show.
const tables = (): Tables => ({
	memories: ["b", "a", "c"].map((id) => ({ id, superseded_at: null })),
	note_versions: [
		{ note_id: "b", version: 1 },
		{ note_id: "a", version: 2 },
		{ note_id: "a", version: 1 },
	],
	parts: [3, 1, 2].map((id) => ({ id, superseded_at: "2026-03-01" })),
});

function app(maxRows?: number) {
	const fake = fakePostgrest(tables(), maxRows);
	return { ...fake, library: database(fake.send) };
}

test("every row of a table is read once, by primary key", async () => {
	const { library } = app(1);
	const rows = async (table: Table) => {
		const all: unknown[] = [];
		let after: string | null = null;
		do {
			const page: Awaited<ReturnType<typeof library.read>> = await library.read(
				table,
				after,
			);
			all.push(...page.rows);
			after = page.next;
		} while (after);
		return all;
	};
	expect(await rows("memories")).toEqual(
		["a", "b", "c"].map((id) => ({ id, superseded_at: null })),
	);
	expect(await rows("note_versions")).toEqual(
		tables().note_versions?.reverse() ?? [],
	);
	expect(
		(await rows("parts")).map((row) => (row as { id: number }).id),
	).toEqual([1, 2, 3]);
});

test("a read takes no cursor of the caller's own making", async () => {
	const { library, requests } = app();
	const forge = (value: unknown) =>
		Buffer.from(JSON.stringify(value)).toString("base64url");
	for (const cursor of [
		"bm9uc2Vuc2U",
		forge(["memories", 'a",id.not.is.null']),
		forge(["parts", 1]),
		forge(["memories", "a", "b"]),
	])
		await expect(library.read("memories", cursor)).rejects.toThrow(
			"wasn't understood",
		);
	for (const table of ["allowed_subjects", "toString"])
		await expect(library.read(table as Table, null)).rejects.toThrow(
			"No such table.",
		);
	expect(requests).toEqual([]);
});

test("no answer at all is one plain message, and signed out stays signed out", async () => {
	const failing = (error: Error) =>
		database(async () => Promise.reject(error)).call("search", {});
	await expect(failing(new TypeError("fetch failed"))).rejects.toThrow(
		"Couldn't reach your library.",
	);
	await expect(failing(new SignedOut())).rejects.toBeInstanceOf(SignedOut);
});

test("only a refusal by the database itself counts against what was sent", async () => {
	const { library, state } = app();
	const thrown = async (status: number, body: unknown) => {
		state.refusal = { status, body };
		return library.call("import_records", {}).then(
			() => null,
			(error: unknown) => error,
		);
	};
	for (const [status, code] of [
		[400, "PT400"],
		[409, "PT409"],
		[409, "23505"],
		[400, "22P02"],
		[500, "57014"],
		[400, "P0001"],
	] as const)
		expect(await thrown(status, { code, message: "m" })).toBeInstanceOf(
			Rejected,
		);
	for (const [status, body] of [
		[429, { code: "PT429", message: "Too many." }],
		[429, {}],
		[502, "bad gateway"],
		[503, { code: "PGRST001", message: "no connection" }],
		[540, { message: "project paused" }],
		[404, { code: "42P01", message: "no such table" }],
		[403, { code: "42501", message: "denied" }],
	] as const) {
		const error = await thrown(status, body);
		expect(error).toBeInstanceOf(Error);
		expect(error).not.toBeInstanceOf(Rejected);
		expect(error).not.toBeInstanceOf(SignedOut);
	}
	const signedOut = await thrown(401, {});
	expect(signedOut).toBeInstanceOf(SignedOut);
	expect(signedOut).toBeInstanceOf(UserError);
	// A stored message is shown only when the database wrote it for the owner.
	expect(
		((await thrown(409, { code: "23505", message: "Key (x)=(y)" })) as Error)
			.message,
	).not.toContain("Key");
});

test("functions are called by name, however big the body", async () => {
	const { library, state, requests } = app();
	state.rpc.library_size = 12;
	expect(await library.call("library_size", {})).toBe(12);
	const big = "a".repeat(8_000_000);
	await library.call("library_size", { big });
	expect(requests.at(-1)?.body?.length).toBeGreaterThan(8_000_000);
	const before = requests.length;
	for (const name of ["../records", "a?b=1", "A", ""])
		await expect(library.call(name, {})).rejects.toThrow();
	expect(requests).toHaveLength(before);
});
