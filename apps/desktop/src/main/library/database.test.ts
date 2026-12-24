import { expect, test } from "bun:test";
import { SignedOut } from "../auth/signed-out.ts";
import { UserError } from "../bridge.ts";
import { after, database, Rejected, type Table, TooSlow } from "./database.ts";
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

const thrownBy = (status: number, body: unknown) => {
	const { library, state } = app();
	state.refusal = { status, body };
	return library.call("import_records", {}).then(
		() => null,
		(error: unknown) => error as Error,
	);
};

test("only a refusal that would happen again counts against what was sent", async () => {
	for (const [status, code] of [
		[400, "PT400"],
		[409, "PT409"],
		[409, "23505"],
		[400, "22P02"],
		[400, "P0001"],
		[413, undefined],
		// Half an emoji, say.
		[400, "PGRST102"],
	] as const)
		expect(await thrownBy(status, { code, message: "m" })).toBeInstanceOf(
			Rejected,
		);
});

test("too slow is its own thing: not refused, and not a plain retry", async () => {
	const error = await thrownBy(500, { code: "57014", message: "canceled" });
	expect(error).toBeInstanceOf(TooSlow);
	expect(error).toBeInstanceOf(UserError);
	expect(error).not.toBeInstanceOf(Rejected);
});

test("a server that is busy or away can be tried again", async () => {
	for (const [status, body] of [
		[429, {}],
		[502, "bad gateway"],
		[503, { code: "PGRST001", message: "no connection" }],
		[540, { message: "project paused" }],
	] as const) {
		const error = await thrownBy(status, body);
		expect(error).toBeInstanceOf(UserError);
		expect(error).not.toBeInstanceOf(Rejected);
		expect(error?.message).toBe("Couldn't reach your library.");
	}
	const limited = await thrownBy(429, { code: "PT429", message: "Too many." });
	expect(limited).not.toBeInstanceOf(Rejected);
	expect(limited?.message).toBe("Too many.");
});

test("our own mistakes say nothing of the database's", async () => {
	for (const [status, code] of [
		[404, "42P01"],
		[403, "42501"],
		[500, "42703"],
	] as const) {
		const error = await thrownBy(status, { code, message: "secret_table" });
		expect(error).toBeInstanceOf(Error);
		// The bridge turns anything that isn't a UserError into one fixed line.
		expect(error).not.toBeInstanceOf(UserError);
		expect(error?.message).not.toContain("secret_table");
	}
});

test("signed out, and stored words that aren't ours", async () => {
	const signedOut = await thrownBy(401, {});
	expect(signedOut).toBeInstanceOf(SignedOut);
	const taken = await thrownBy(409, { code: "23505", message: "Key (x)=(y)" });
	expect(taken?.message).not.toContain("Key");
});

test("a value can't rewrite the filter it sits in", () => {
	const title = 'a",id.not.is.null),or(id.not.is.null\\';
	const quoted = '"a\\",id.not.is.null),or(id.not.is.null\\\\"';
	expect(after(["title", "id"], [title, "x"], "gt").or).toBe(
		`(title.gt.${quoted},and(title.eq.${quoted},id.gt."x"))`,
	);
});

test("an answer that makes no sense is reported, not read", async () => {
	const answering = (body: string) =>
		database(async () => new Response(body, { status: 200 }));
	await expect(answering('{"a":1}').read("memories", null)).rejects.toThrow(
		"Couldn't reach your library.",
	);
	// It may have been saved, so this mustn't claim it wasn't.
	await expect(answering("<html>").call("save", {})).rejects.toThrow(
		"Couldn't confirm your library's answer.",
	);
});

test("a server that repeats itself can't keep a read going", async () => {
	const library = database(async () => Response.json([{ id: "a" }]));
	const first = await library.read("memories", null);
	await expect(library.read("memories", first.next)).rejects.toThrow(
		"didn't move",
	);
});

test("select takes only the library's own tables", async () => {
	const { library, requests } = app();
	for (const table of ["allowed_subjects", "rpc/x", "toString"])
		await expect(library.select(table as Table, {})).rejects.toThrow(
			"No such table.",
		);
	expect(requests).toEqual([]);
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
