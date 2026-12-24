import { SignedOut } from "../auth/signed-out.ts";
import { UserError } from "../bridge.ts";

/**
 * One request to the signed-in project, for paths under /rest/v1/. It adds the key and the token, renews and
 * repeats once on a 401, and throws SignedOut. It stays in the main process.
 */
export type Send = (path: string, init?: RequestInit) => Promise<Response>;

/** The database answered and refused what was sent, so sending it again won't help. */
export class Rejected extends UserError {}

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

function refusal(status: number, body: unknown): Error {
	if (status === 401) return new SignedOut();
	const { code, message } = (body ?? {}) as Record<string, unknown>;
	const state = typeof code === "string" ? code : "";
	// PT codes are raised by our own functions, with words written for the owner.
	const ours = typeof message === "string" && /^PT4\d\d$/.test(state);
	if (ours)
		return state === "PT429" ? new UserError(message) : new Rejected(message);
	// Bad data, a broken constraint, too large, or too slow inside Postgres.
	if (/^(22|23|54)...$|^57014$|^P0001$/.test(state))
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
	return {
		or: `(${first}.${direction}."${a}",and(${first}.eq."${a}",${second}.${direction}."${b}"))`,
	};
}

const isKey = (value: unknown) =>
	Number.isSafeInteger(value) ||
	(typeof value === "string" && /^[a-z0-9_]{1,40}$/.test(value));

export function database(send: Send) {
	async function request(path: string, init?: RequestInit): Promise<unknown> {
		let response: Response;
		let body: unknown;
		try {
			response = await send(path, init);
			const text = await response.text();
			// A gateway or a paused project may not answer in JSON.
			try {
				body = text ? JSON.parse(text) : null;
			} catch (error) {
				if (response.ok) throw error;
			}
		} catch (error) {
			if (error instanceof UserError) throw error;
			throw new UserError(UNREACHABLE);
		}
		if (!response.ok) throw refusal(response.status, body);
		return body;
	}

	const select = (table: Table, params: Record<string, string>) =>
		request(`/rest/v1/${table}?${new URLSearchParams(params)}`) as Promise<
			Row[]
		>;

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
			if (!Object.hasOwn(TABLES, table)) throw new Error("No such table.");
			const key: readonly string[] = TABLES[table];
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
			return {
				rows,
				next: last
					? encodeCursor([table, ...key.map((column) => last[column])])
					: null,
			};
		},
	};
}
export type Library = ReturnType<typeof database>;
