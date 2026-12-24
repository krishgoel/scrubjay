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

test("JSON with too many values is refused unparsed", () => {
	// Commas inside a string still count, so this stays cheap if the guard goes.
	const many = Buffer.from(`"${",".repeat(25_000_001)}"`);
	expect(() => parseJson(many)).toThrow(/^JSON has too many values$/);
});

test("reads a ZIP64 archive", () => {
	const bytes = buildZip([{ name: "a.json", data: "[1]", wide: true }], {
		zip64: true,
	});
	expect(readAll(bytes).map(String)).toEqual(["[1]"]);
});

test("a file system error never names the path", () => {
	expect(() => listZip(join(directory, "private.zip"))).toThrow(
		/^ZIP file cannot be read$/,
	);
});

test("keeps the path as a label, to tell same-named files apart", () => {
	const entries = zip(
		{ name: "one/a.json", data: "1" },
		{ name: "two/a.json", data: "2" },
	);
	expect(entries.map((entry) => entry.path)).toEqual([
		"one/a.json",
		"two/a.json",
	]);
});

test.each(["..", "folder/.", "a\0.json", "a\n.json", "b\r/a.json"])(
	"skips and reports the name %j",
	(name) => {
		const [entry] = zip({ name, data: "1" });
		expect(entry).toMatchObject({
			name: "",
			path: "",
			skipped: "unsafe name",
		});
		expect(() => entry?.read()).toThrow("skipped");
	},
);

test("a comment that only looks like it ends an end record", () => {
	const bytes = buildZip([{ name: "a.json", data: "[1]" }]);
	bytes.writeUInt16LE(40, bytes.length - 2);
	const padded = Buffer.concat([bytes, Buffer.alloc(40)]);
	expect(readAll(padded).map(String)).toEqual(["[1]"]);
});

test("skips and reports symlinks", () => {
	const [entry] = zip({
		name: "link.json",
		data: "/etc/hosts",
		claim: { mode: 0o120777 },
	});
	expect(entry).toMatchObject({ name: "", skipped: "symlink" });
	expect(() => entry?.read()).toThrow("skipped");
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

	const one = [{ name: "a.json", data: "[1,2,3]" }];
	type Damage = (bytes: Buffer) => Buffer | undefined;
	const at = (bytes: Buffer, signature: string) => bytes.indexOf(signature);
	const local = "PK\x03\x04";
	const central = "PK\x01\x02";
	const end = "PK\x05\x06";
	const record = "PK\x06\x06";
	const patch =
		(signature: string, offset: number, value: number): Damage =>
		(bytes) => {
			bytes.writeUInt32LE(value, at(bytes, signature) + offset);
			return undefined;
		};
	/** Adds `change` to the end record's 16-bit entry count. */
	const count =
		(change: number): Damage =>
		(bytes) => {
			const field = at(bytes, end) + 10;
			bytes.writeUInt16LE(bytes.readUInt16LE(field) + change, field);
			return undefined;
		};
	const gap: Damage = (bytes) => {
		const split = at(bytes, end);
		return Buffer.concat([
			bytes.subarray(0, split),
			Buffer.alloc(8),
			bytes.subarray(split),
		]);
	};
	test.each([
		["a damaged directory", patch(central, 0, 0), "directory is damaged"],
		["a count too high", count(1), "directory is damaged"],
		["a count too low", count(-1), "entry count"],
		["a gap before the end record", gap, "misplaced"],
		["a damaged local header", patch(local, 0, 0), "header is damaged"],
		["unreadable compressed data", patch(local, 36, -1 >>> 0), "decompressed"],
		["a wrong checksum", patch(central, 16, 1), "checksum"],
		["less data than declared", patch(central, 24, 100), "checksum"],
	] as [string, Damage, string][])("%s", (_, damage, error) => {
		const bytes = buildZip(one);
		expect(() => readAll(damage(bytes) ?? bytes)).toThrow(error);
	});

	test.each([
		["no 64-bit record", patch(record, 0, 0), "64-bit record is missing"],
		["a gap after the record", patch(record, 4, 40), "64-bit record"],
		["a directory that misses it", patch(record, 40, 1), "misplaced"],
	] as [string, Damage, string][])("ZIP64 with %s", (_, damage, error) => {
		const bytes = buildZip(one, { zip64: true });
		damage(bytes);
		expect(() => readAll(bytes)).toThrow(error);
	});

	test("ZIP64 sizes without their extra field", () => {
		const bytes = buildZip(one, { zip64: true });
		bytes.writeUInt32LE(0xffffffff, at(bytes, central) + 24);
		expect(() => readAll(bytes)).toThrow("64-bit sizes are missing");
	});

	test("a directory over the size cap", () => {
		const size = 70_000_000;
		const bytes = buildZip([]);
		bytes.writeUInt32LE(size, 12);
		const path = join(directory, "wide.zip");
		const file = openSync(path, "w");
		writeSync(file, bytes, 0, bytes.length, size);
		closeSync(file);
		expect(() => listZip(path)).toThrow("too many");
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
		const bytes = buildZip([], { zip64: true });
		bytes.writeBigUInt64LE(300_000n, 32);
		expect(() => open(bytes)).toThrow("too many");
	});

	test("not a ZIP at all", () => {
		expect(() => open(Buffer.from("plain text"))).toThrow("ZIP");
	});
});

test("a JSON error never quotes the file", () => {
	const read = () => parseJson(Buffer.from('{"secret words": oops}'));
	expect(read).toThrow(/^not valid JSON$/);
});
