import { SignedOut } from "../auth/signed-out.ts";
import { UserError } from "../bridge.ts";

/**
 * One request to the signed-in project, for paths under /rest/v1/. It adds the key and the token, renews and
 * repeats once on a 401, and throws SignedOut. It stays in the main process.
 */
export type Send = (path: string, init?: RequestInit) => Promise<Response>;

/** The database answered and refused what was sent, so sending it again won't help. */
export class Rejected extends UserError {}

/** Refused because it isn't as the caller last saw it, or is already there. */
export class Conflict extends Rejected {}

/**
 * Postgres gave up on a slow statement. Not refused: a smaller batch may pass, so
 * no single record should be blamed for it.
 */
export class TooSlow extends UserError {}

export type Row = Record<string, unknown>;

/** Every table of the library, with its primary key. */
const TABLES = {
	projects: ["id"],
	sources: ["id"],
	records: ["id"],
	parts: ["id"],
	runs: ["id"],
	notes: ["id"],
	note_versions: ["note_id", "version"],
	memories: ["id"],
	memory_versions: ["memory_id", "version"],
	memory_evidence: ["id"],
	operations: ["id"],
} as const;
export type Table = keyof typeof TABLES;

const UNREACHABLE = "Couldn't reach your library.";
const BAD_CURSOR = "That request wasn't understood.";

const checked = (table: Table) => {
	if (!Object.hasOwn(TABLES, table)) throw new Error("No such table.");
	return table;
};

function refusal(status: number, body: unknown): Error {
	if (status === 401) return new SignedOut();
	const { code, message } = (body ?? {}) as Record<string, unknown>;
	const state = typeof code === "string" ? code : "";
	// PT codes are raised by our own functions, with words written for the owner.
	const ours = typeof message === "string" && /^PT4\d\d$/.test(state);
	if (ours) {
		if (state === "PT429") return new UserError(message);
		return state === "PT409" ? new Conflict(message) : new Rejected(message);
	}
	if (state === "57014")
		return new TooSlow("Your library took too long. Try again.");
	// Bad data, a broken constraint or too large: the same again would fail.
	// PGRST102 is a body PostgREST can't parse, such as half an emoji.
	if (status === 413 || /^(22|23|54)...$|^P0001$|^PGRST102$/.test(state))
		return new Rejected("Your library didn't accept that.");
	// A missing table or column is our bug. A busy or paused server is not.
	const down = status >= 500 || status === 429 || state.startsWith("PGRST00");
	return down && !state.startsWith("42")
		? new UserError(UNREACHABLE)
		: new Error("The database refused a request.");
}

export const encodeCursor = (values: unknown[]) =>
	Buffer.from(JSON.stringify(values)).toString("base64url");

/** Cursors come back from a window, so only the exact shape asked for gets through. */
export function decodeCursor(
	cursor: string,
	tag: string,
	checks: ((value: unknown) => boolean)[],
): (string | number)[] {
	let values: unknown;
	try {
		values = JSON.parse(Buffer.from(cursor, "base64url").toString());
	} catch {}
	if (
		!Array.isArray(values) ||
		values[0] !== tag ||
		values.length !== checks.length + 1 ||
		!checks.every((check, i) => check(values[i + 1]))
	)
		throw new UserError(BAD_CURSOR);
	return values.slice(1);
}

/** Rows after the given key, in the order of `columns`. */
export function after(
	columns: readonly string[],
	values: (string | number)[],
	direction: "gt" | "lt",
): Record<string, string> {
	const [first, second] = columns;
	const [a, b] = values;
	if (!second) return { [first as string]: `${direction}.${a}` };
	// Inside `or`, a quote or backslash in a value would end it early.
	const quoted = (value: unknown) =>
		`"${String(value).replace(/[\\"]/g, "\\$&")}"`;
	return {
		or: `(${first}.${direction}.${quoted(a)},and(${first}.eq.${quoted(a)},${second}.${direction}.${quoted(b)}))`,
	};
}

const isKey = (value: unknown) =>
	Number.isSafeInteger(value) ||
	(typeof value === "string" && /^[a-z0-9_]{1,40}$/.test(value));

export function database(send: Send) {
	/**
	 * A failure doesn't say whether a write happened: the answer can be lost after
	 * the database saved. Every caller that writes must be safe to repeat.
	 */
	async function request(path: string, init?: RequestInit): Promise<unknown> {
		let response: Response;
		let text: string;
		try {
			response = await send(path, init);
			text = await response.text();
		} catch (error) {
			if (error instanceof UserError) throw error;
			throw new UserError(UNREACHABLE);
		}
		let body: unknown = null;
		try {
			if (text) body = JSON.parse(text);
		} catch {
			// A gateway or a paused project may not answer a failure in JSON.
			if (response.ok)
				throw new UserError("Couldn't confirm your library's answer.");
		}
		if (!response.ok) throw refusal(response.status, body);
		return body;
	}

	async function select(table: Table, params: Record<string, string>) {
		const rows = await request(
			`/rest/v1/${checked(table)}?${new URLSearchParams(params)}`,
		);
		if (!Array.isArray(rows)) throw new UserError(UNREACHABLE);
		return rows as Row[];
	}

	return {
		select,
		/** A database function. */
		async call(name: string, args: object): Promise<unknown> {
			if (!/^[a-z_]+$/.test(name)) throw new Error("No such function.");
			return request(`/rest/v1/rpc/${name}`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(args),
			});
		},
		/**
		 * A page of a table's rows as stored, by primary key, so a row is never
		 * skipped or repeated when others arrive. `next` is null once a page is empty.
		 */
		async read(table: Table, next: string | null) {
			const key: readonly string[] = TABLES[checked(table)];
			const rows = await select(table, {
				select: "*",
				order: key.map((column) => `${column}.asc`).join(),
				...(next === null
					? {}
					: after(
							key,
							decodeCursor(
								next,
								table,
								key.map(() => isKey),
							),
							"gt",
						)),
			});
			const last = rows.at(-1);
			const moved = last
				? encodeCursor([table, ...key.map((column) => last[column])])
				: null;
			// Or a server that ignores the filter would be read forever.
			if (moved && moved === next) throw new Error("The read didn't move.");
			return { rows, next: moved };
		},
	};
}
export type Library = ReturnType<typeof database>;
