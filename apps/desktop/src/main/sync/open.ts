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

/** The real path, if it is a regular file inside `root`. */
export function inside(root: string, path: string): string {
	const real = realpathSync(path);
	if (!real.startsWith(realpathSync(root) + sep))
		throw new Refused("The file points outside its folder.");
	// Before any open: opening a pipe waits for a writer.
	if (!statSync(real).isFile()) throw new Refused("That is not a file.");
	return real;
}

export function readInside(root: string, path: string, max = MAX_BYTES) {
	// The flags cover a file swapped for a link or a pipe since the check.
	const file = openSync(
		inside(root, path),
		constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
	);
	try {
		const stat = fstatSync(file);
		if (!stat.isFile()) throw new Refused("That is not a file.");
		if (stat.size > max) throw new Refused(TOO_LARGE);
		// Only as much as there was: a file still being written keeps growing.
		const data = Buffer.alloc(stat.size);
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
