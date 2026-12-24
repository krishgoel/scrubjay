import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { crc32, inflateRawSync } from "node:zlib";

/**
 * A small ZIP reader for untrusted exports. Nothing is written to disk, symlinks
 * and unsafe names are skipped, and errors never carry anything from the file or
 * the user's path to it.
 */
const MAX_ENTRIES = 200_000;
const MAX_DIRECTORY = 64_000_000;
/** Just under V8's longest string. */
const MAX_ENTRY = 500_000_000;
const MAX_RATIO = 200;
/** Tiny files compress far past any ratio without being a threat. */
const RATIO_FLOOR = 1_000_000;
/**
 * Parsed objects cost far more than their bytes, and running out of heap cannot
 * be caught. Real exports sit well under this.
 */
const MAX_VALUES = 25_000_000;
/** Control characters and line separators. */
const UNPRINTABLE = /[\p{Cc}\p{Zl}\p{Zp}]/u;

export interface ZipEntry {
	/** The last segment of the path; empty if skipped. */
	name: string;
	/** Which ZIP of several it came from: its files are read after the earlier ones'. */
	part?: number;
	/**
	 * The path inside the archive, to tell same-named files apart. Untrusted: a
	 * label only, never a place to write.
	 */
	path: string;
	/** Set on an entry that will not be read, so the import can report it. */
	skipped?: "symlink" | "unsafe name";
	read(): Buffer;
}

function check(ok: boolean, what: string): asserts ok {
	if (!ok) throw new Error(`ZIP ${what}`);
}

/** Node's own errors name the full path, which holds the user's name. */
function onDisk<T>(path: string, use: (file: number, size: number) => T): T {
	let file: number | undefined;
	try {
		file = openSync(path, "r");
		return use(file, fstatSync(file).size);
	} catch (error) {
		const ours = error instanceof Error && error.message.startsWith("ZIP ");
		throw ours ? error : new Error("ZIP file cannot be read");
	} finally {
		if (file !== undefined) closeSync(file);
	}
}

const readAt = (path: string, offset: number, length: number): Buffer =>
	onDisk(path, (file) => {
		const buffer = Buffer.alloc(length);
		for (let done = 0; done < length; ) {
			const read = readSync(file, buffer, done, length - done, offset + done);
			check(read > 0, "is truncated");
			done += read;
		}
		return buffer;
	});

const u64 = (buffer: Buffer, at: number) => Number(buffer.readBigUInt64LE(at));

/** Where the central directory is, from the end record or its ZIP64 form. */
function findDirectory(path: string, fileSize: number) {
	const tailSize = Math.min(fileSize, 22 + 0xffff);
	const tail = readAt(path, fileSize - tailSize, tailSize);
	// A comment may hold the signature, so the record must also end the file.
	let at = tail.length - 22;
	while (
		at >= 0 &&
		(tail.readUInt32LE(at) !== 0x06054b50 ||
			at + 22 + tail.readUInt16LE(at + 20) !== tail.length)
	)
		at--;
	check(at >= 0, "end record is missing");
	const endAt = fileSize - tailSize + at;
	const locator = endAt >= 20 ? readAt(path, endAt - 20, 20) : undefined;
	// Without a locator the ordinary record stands, even for exactly 65,535
	// entries, which fills its count without needing the wide one.
	if (locator?.readUInt32LE(0) !== 0x07064b50)
		return {
			count: tail.readUInt16LE(at + 10),
			size: tail.readUInt32LE(at + 12),
			offset: tail.readUInt32LE(at + 16),
			end: endAt,
		};
	const wideAt = u64(locator, 8);
	const end = readAt(path, wideAt, 56);
	check(
		end.readUInt32LE(0) === 0x06064b50 &&
			wideAt + 12 + u64(end, 4) === endAt - 20,
		"64-bit record is missing",
	);
	return {
		count: u64(end, 32),
		size: u64(end, 40),
		offset: u64(end, 48),
		end: wideAt,
	};
}

/** Values too big for 32 bits live in the ZIP64 extra field, in this order. */
function widen(extra: Buffer, values: number[]): number[] {
	let at = 0;
	while (at + 4 <= extra.length && extra.readUInt16LE(at) !== 1)
		at += 4 + extra.readUInt16LE(at + 2);
	let next = at + 4;
	return values.map((value) => {
		if (value !== 0xffffffff) return value;
		check(next + 8 <= extra.length, "64-bit sizes are missing");
		next += 8;
		return u64(extra, next - 8);
	});
}

export function listZip(path: string): ZipEntry[] {
	const fileSize = onDisk(path, (_, size) => size);
	const { count, size, offset, end } = findDirectory(path, fileSize);
	check(count <= MAX_ENTRIES && size <= MAX_DIRECTORY, "has too many entries");
	// Anywhere else, and a second directory could be hiding what this one omits.
	check(offset + size === end, "directory is misplaced");
	const directory = readAt(path, offset, size);
	const entries: ZipEntry[] = [];
	let at = 0;
	let packedTotal = 0;
	for (let index = 0; index < count; index++) {
		check(
			at + 46 <= size && directory.readUInt32LE(at) === 0x02014b50,
			"directory is damaged",
		);
		const flags = directory.readUInt16LE(at + 8);
		const method = directory.readUInt16LE(at + 10);
		const crc = directory.readUInt32LE(at + 16);
		const mode = directory.readUInt32LE(at + 38) >>> 16;
		const nameEnd = at + 46 + directory.readUInt16LE(at + 28);
		const extraEnd = nameEnd + directory.readUInt16LE(at + 30);
		const fullName = directory.toString("utf8", at + 46, nameEnd);
		const [unpacked = 0, packed = 0, header = 0] = widen(
			directory.subarray(nameEnd, extraEnd),
			[24, 20, 42].map((field) => directory.readUInt32LE(at + field)),
		);
		at = extraEnd + directory.readUInt16LE(at + 32);

		// Entries that share data would let a small file inflate without limit.
		packedTotal += packed;
		check(packedTotal <= fileSize, "entries overlap");

		const name = fullName.split(/[/\\]/).pop();
		if (!name) continue; // a folder
		const skipped =
			(mode & 0o170000) === 0o120000
				? "symlink"
				: name === "." || name === ".." || UNPRINTABLE.test(fullName)
					? "unsafe name"
					: undefined;
		if (skipped) {
			entries.push({
				name: "",
				path: "",
				skipped,
				read() {
					throw new Error(`ZIP entry skipped: ${skipped}`);
				},
			});
			continue;
		}
		entries.push({
			name,
			path: fullName,
			read() {
				check((flags & 1) === 0, "entry is encrypted");
				check(method === 0 || method === 8, "compression is unsupported");
				// Both are allocated, so both are capped.
				check(
					unpacked <= MAX_ENTRY && packed <= MAX_ENTRY,
					"entry is too large",
				);
				check(
					unpacked <= Math.max(RATIO_FLOOR, packed * MAX_RATIO),
					"entry is compressed suspiciously well",
				);
				const local = readAt(path, header, 30);
				check(local.readUInt32LE(0) === 0x04034b50, "header is damaged");
				const start =
					header + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
				const raw = readAt(path, start, packed);
				let data = raw;
				if (method === 8) {
					try {
						data = inflateRawSync(raw, {
							maxOutputLength: Math.max(unpacked, 1),
						});
					} catch {
						check(false, "entry cannot be decompressed");
					}
				}
				check(
					data.length === unpacked && crc32(data) === crc,
					"entry does not match its checksum",
				);
				return data;
			},
		});
	}
	// A count lower than the truth would import part of the archive in silence.
	check(at === size, "directory does not match its entry count");
	return entries;
}

/** `JSON.parse` quotes the input in its errors, which must not reach a log. */
export function parseJson(data: Buffer): unknown {
	// Every value follows one of `{` `[` `,`. Those in strings count too.
	let values = 0;
	for (let at = 0; at < data.length; at++) {
		const byte = data[at];
		if (byte === 0x7b || byte === 0x5b || byte === 0x2c) values++;
	}
	if (values > MAX_VALUES) throw new Error("JSON has too many values");
	try {
		return JSON.parse(new TextDecoder().decode(data));
	} catch {
		throw new Error("not valid JSON");
	}
}
