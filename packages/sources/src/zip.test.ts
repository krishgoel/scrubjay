import { afterAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
	closeSync,
	mkdtempSync,
	openSync,
	rmSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildZip, type TestEntry } from "./testing/zip.ts";
import { listZip, parseJson } from "./zip.ts";

const directory = mkdtempSync(join(tmpdir(), "zip-test-"));
afterAll(() => rmSync(directory, { recursive: true }));

let files = 0;
function open(bytes: Buffer) {
	const path = join(directory, `${files++}.zip`);
	writeFileSync(path, bytes);
	return listZip(path);
}
const zip = (...entries: TestEntry[]) => open(buildZip(entries));
const readAll = (bytes: Buffer) => open(bytes).map((entry) => entry.read());

test("reads entries by file name, ignoring the path", () => {
	const entries = zip(
		{ name: "../../etc/chats.json", data: "[1]" },
		{ name: "a\\b\\other.json", data: "{}" },
		{ name: "folder/", data: "" },
	);
	expect(entries.map((entry) => entry.name)).toEqual([
		"chats.json",
		"other.json",
	]);
	expect(entries[0]?.read().toString()).toBe("[1]");
});

test("an end-record signature inside the comment is not the end record", () => {
	const comment = Buffer.from("see PK\x05\x06 above, and more words after it");
	const bytes = buildZip([{ name: "a.json", data: "[1]" }]);
	bytes.writeUInt16LE(comment.length, bytes.length - 2);
	expect(readAll(Buffer.concat([bytes, comment])).map(String)).toEqual(["[1]"]);
});

test("65,535 entries need no 64-bit record", () => {
	const entries = Array.from({ length: 0xffff }, () => ({
		name: "a",
		data: "",
	}));
	expect(zip(...entries)).toHaveLength(0xffff);
});

test("JSON that would expand into too many values is refused unparsed", () => {
	const bomb = Buffer.alloc(90_000_003, "{},");
	expect(() => parseJson(bomb)).toThrow(/^JSON has too many values$/);
});

test("skips symlinks", () => {
	expect(
		zip({ name: "link.json", data: "/etc/hosts", claim: { mode: 0o120777 } }),
	).toEqual([]);
});

describe("refuses a hostile archive", () => {
	const big = { claim: { size: 400_000_000, compressed: 4_000_000 } };
	const hostile: [string, Partial<TestEntry>[], error: string][] = [
		[
			"an entry over the size cap",
			[{ data: randomBytes(3_100_000), claim: { size: 600_000_000 } }],
			"too large",
		],
		["a compression bomb", [{ data: "0".repeat(5_000_000) }], "suspiciously"],
		["overlapping entries", [big, big], "overlap"],
		["a header past the end", [{ claim: { offset: 10_000 } }], "truncated"],
		["data past the end", [{ claim: { compressed: 100 } }], "truncated"],
		["more data than declared", [{ claim: { size: 2 } }], "decompressed"],
		["an encrypted entry", [{ claim: { flags: 1 } }], "encrypted"],
		["an unknown compression", [{ claim: { method: 12 } }], "unsupported"],
	];
	test.each(hostile)("%s", (_, entries, error) => {
		const bytes = buildZip(
			entries.map((entry) => ({ name: "a.json", data: "[1,2,3]", ...entry })),
		);
		expect(() => readAll(bytes)).toThrow(error);
	});

	test("an entry whose packed bytes are over the size cap", () => {
		const gap = 600_000_000;
		const bytes = buildZip([
			{ name: "a.json", data: "[1]", claim: { compressed: gap, offset: gap } },
		]);
		const end = bytes.length - 22;
		bytes.writeUInt32LE(bytes.readUInt32LE(end + 16) + gap, end + 16);
		const path = join(directory, "sparse.zip");
		// A sparse file: it claims the space without using it.
		const file = openSync(path, "w");
		writeSync(file, bytes, 0, bytes.length, gap);
		closeSync(file);
		expect(() => listZip(path)[0]?.read()).toThrow("too large");
	});

	test("too many entries", () => {
		const end = buildZip([]);
		// A ZIP64 end record claiming more entries than we will walk.
		const wide = Buffer.alloc(56 + 20);
		wide.writeUInt32LE(0x06064b50, 0);
		wide.writeBigUInt64LE(300_000n, 32);
		wide.writeUInt32LE(0x07064b50, 56);
		end.writeUInt16LE(0xffff, 10);
		expect(() => open(Buffer.concat([wide, end]))).toThrow("too many");
	});

	test("corrupted content", () => {
		const bytes = buildZip([{ name: "a.json", data: "[1,2,3]" }]);
		const at = bytes.indexOf("PK\x01\x02") + 16;
		bytes.writeUInt32LE(1, at);
		expect(() => readAll(bytes)).toThrow("checksum");
	});

	test("not a ZIP at all", () => {
		expect(() => open(Buffer.from("plain text"))).toThrow("ZIP");
	});
});

test("a JSON error never quotes the file", () => {
	const read = () => parseJson(Buffer.from('{"secret words": oops}'));
	expect(read).toThrow(/^not valid JSON$/);
});
