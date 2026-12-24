/**
 * Opens the owner's files for reading, and only those: nothing outside the
 * source's folder, no pipe or device, and no more than a set size.
 */
import {
	closeSync,
	constants,
	fstatSync,
	openSync,
	readSync,
	realpathSync,
	statSync,
} from "node:fs";
import { sep } from "node:path";
import { createZstdDecompress } from "node:zlib";

/** A reason that is safe to show: it never holds a path or content. */
export class Refused extends Error {}

/** A longer file would not fit in one string. */
export const MAX_BYTES = 400_000_000;
const TOO_LARGE = "The file is too large to read.";
export const OUTSIDE = "The file points outside its folder.";
export const NOT_A_FILE = "That is not a file.";

/** The real path, if it is a regular file inside `root`. */
export function inside(root: string, path: string): string {
	const real = realpathSync(path);
	if (!real.startsWith(realpathSync(root) + sep)) throw new Refused(OUTSIDE);
	// Before any open: opening a pipe waits for a writer.
	if (!statSync(real).isFile()) throw new Refused(NOT_A_FILE);
	return real;
}

const whereNow = (root: string, path: string) => {
	try {
		return statSync(inside(root, path));
	} catch {
		return undefined;
	}
};

/**
 * Opens a regular file inside `root` for reading. A folder above it can be
 * swapped for a link after the check, so what opened is checked against what
 * the path still leads to. The caller closes it.
 */
export function openInside(root: string, path: string, open = openSync) {
	const real = inside(root, path);
	// The flags cover the file itself becoming a link or a pipe.
	const file = open(
		real,
		constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
	);
	try {
		const opened = fstatSync(file);
		const there = whereNow(root, real);
		if (opened.dev !== there?.dev || opened.ino !== there.ino)
			throw new Refused("The file changed while it was being opened.");
		if (!opened.isFile()) throw new Refused(NOT_A_FILE);
		return file;
	} catch (error) {
		closeSync(file);
		throw error;
	}
}

export function readInside(root: string, path: string, max = MAX_BYTES) {
	const file = openInside(root, path);
	try {
		const { size } = fstatSync(file);
		if (size > max) throw new Refused(TOO_LARGE);
		// Only as much as there was: a file still being written keeps growing.
		const data = Buffer.alloc(size);
		let done = 0;
		while (done < data.length) {
			const read = readSync(file, data, done, data.length - done, done);
			if (!read) break;
			done += read;
		}
		return data.subarray(0, done);
	} finally {
		closeSync(file);
	}
}

/** Stops as soon as the output passes `max`, however little went in. */
export async function unzstd(data: Buffer, max = MAX_BYTES): Promise<Buffer> {
	const stream = createZstdDecompress();
	stream.end(data);
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of stream) {
		size += (chunk as Buffer).length;
		if (size > max) throw new Refused(TOO_LARGE);
		chunks.push(chunk as Buffer);
	}
	return Buffer.concat(chunks);
}
