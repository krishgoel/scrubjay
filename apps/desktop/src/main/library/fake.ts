// The part of PostgREST the library reads use, over invented rows. An unknown
// column is an error, as it is there.
import type { Send } from "./database.ts";

type Row = Record<string, unknown>;
export type Tables = Record<string, Row[]>;

/** Splits on commas that aren't inside brackets. */
function split(list: string): string[] {
	const out: string[] = [];
	let depth = 0;
	let from = 0;
	for (let i = 0; i <= list.length; i++) {
		if (list[i] === "(") depth++;
		else if (list[i] === ")") depth--;
		else if (i === list.length || (list[i] === "," && depth === 0)) {
			out.push(list.slice(from, i));
			from = i + 1;
		}
	}
	return out;
}

const column = (row: Row, name: string) => {
	if (!(name in row)) throw new Error(`no column ${name}`);
	return row[name];
};
const compare = (a: unknown, b: unknown) =>
	a === b ? 0 : (a as string) < (b as string) ? -1 : 1;

function test(row: Row, name: string, filter: string): boolean {
	const [op = "", ...rest] = filter.split(".");
	const raw = rest.join(".").replace(/^"|"$/g, "");
	const value = column(row, name);
	if (op === "is" && raw === "null") return value === null;
	const wanted = typeof value === "number" ? Number(raw) : raw;
	if (op === "eq") return value === wanted;
	if (op === "neq") return value !== wanted;
	if (op === "gt") return compare(value, wanted) > 0;
	if (op === "lt") return compare(value, wanted) < 0;
	if (op === "in")
		return raw
			.slice(1, -1)
			.split(",")
			.includes(value as string);
	throw new Error(`no operator ${op}`);
}

function term(row: Row, text: string): boolean {
	if (text.startsWith("and("))
		return split(text.slice(4, -1)).every((part) => term(row, part));
	const [name = "", ...filter] = text.split(".");
	return test(row, name, filter.join("."));
}

function shape(tables: Tables, row: Row, select: string): Row {
	if (select === "*") return { ...row };
	return Object.fromEntries(
		split(select).map((item) => {
			const embed = item.match(/^(?:(\w+):)?(\w+)\((.*)\)$/);
			if (!embed) return [item, column(row, item)];
			const [, alias, table = "", inner = ""] = embed;
			const key = column(row, table === "sources" ? "source_id" : "memory_id");
			const found = tables[table]?.find((other) => other.id === key);
			return [alias ?? table, found ? shape(tables, found, inner) : null];
		}),
	);
}

export function fakePostgrest(tables: Tables, maxRows = 1000) {
	const requests: { path: string; body: string | undefined }[] = [];
	const state = {
		/** What every request is answered with instead. */
		refusal: null as { status: number; body: unknown } | null,
		rpc: {} as Record<string, unknown>,
	};
	const send: Send = async (path, init) => {
		requests.push({ path, body: init?.body as string | undefined });
		if (state.refusal)
			return Response.json(state.refusal.body, {
				status: state.refusal.status,
			});
		const url = new URL(path, "http://database");
		const name = url.pathname.replace("/rest/v1/", "");
		if (name.startsWith("rpc/")) return Response.json(state.rpc[name.slice(4)]);
		let rows = [...(tables[name] ?? [])];
		let select = "*";
		let limit = maxRows;
		let offset = 0;
		for (const [key, value] of url.searchParams) {
			if (key === "select") select = value;
			else if (key === "limit") limit = Math.min(Number(value), maxRows);
			else if (key === "offset") offset = Number(value);
			else if (key === "or")
				rows = rows.filter((row) =>
					split(value.slice(1, -1)).some((part) => term(row, part)),
				);
			else if (key === "and")
				rows = rows.filter((row) => term(row, `and${value}`));
			else if (key !== "order")
				rows = rows.filter((row) => test(row, key, value));
		}
		const order = url.searchParams.get("order")?.split(",") ?? [];
		rows.sort((a, b) => {
			for (const by of order) {
				const [key = "", direction] = by.split(".");
				const sign = compare(column(a, key), column(b, key));
				if (sign) return direction === "desc" ? -sign : sign;
			}
			return 0;
		});
		return Response.json(
			rows
				.slice(offset, offset + limit)
				.map((row) => shape(tables, row, select)),
		);
	};
	return { send, requests, state };
}
