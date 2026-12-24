/**
 * Has files read and parsed in another process, one at a time, so that a bad one
 * costs only itself: a process that dies, hangs or grows too large is replaced.
 */
import type { SourceEvent } from "@scrubjay/core";
import { type Job, reply } from "./protocol.ts";

export interface Child {
	send(job: Job): void;
	listen(message: (data: unknown) => void, exit: () => void): void;
	/** At once, however busy it is. */
	kill(): void;
	/** Bytes in use, or 0 if not known yet. */
	memory(): number;
}

export type Read =
	| { events: SourceEvent[]; kind?: "chatgpt" | "claude" | "grok" }
	| { error: string };

// Failures that may not be the file's doing, so it is worth another try.
export const TIMED_OUT = "Reading this file took too long.";
export const STOPPED_ON_FILE = "The reader stopped on this file.";
export const NOT_STARTED = "The reader could not start.";

export function createReader({
	spawn,
	timeoutMs = 120_000,
	// Killed by us well before the heap runs out, which macOS would report.
	maxMemory = 1_500_000_000,
	// What one file may send back, all of which main holds at once.
	maxResult = 500_000_000,
	pollMs = 100,
}: {
	spawn: () => Child;
	timeoutMs?: number;
	maxMemory?: number;
	maxResult?: number;
	pollMs?: number;
}) {
	let child: Child | undefined;
	let waiting:
		| { message(data: unknown): void; end(result: Read): void }
		| undefined;
	let queue: Promise<unknown> = Promise.resolve();
	let last = 0;
	/** Raised by `close`, so that reads asked for before it do not start. */
	let closed = 0;

	function start() {
		const started = spawn();
		child = started;
		started.listen(
			(data) => {
				if (child === started) waiting?.message(data);
			},
			() => {
				if (child !== started) return;
				child = undefined;
				waiting?.end({ error: STOPPED_ON_FILE });
			},
		);
		return started;
	}

	function drop() {
		const old = child;
		child = undefined;
		try {
			old?.kill();
		} catch {
			// It had already gone.
		}
	}

	function one(job: Omit<Job, "id">): Promise<Read> {
		const id = ++last;
		const reader = child ?? start();
		const events: SourceEvent[] = [];
		let held = 0;
		return new Promise((resolve) => {
			const end = (result: Read) => {
				clearTimeout(timer);
				clearInterval(watch);
				waiting = undefined;
				resolve(result);
			};
			const fail = (error: string) => {
				drop();
				end({ error });
			};
			const timer = setTimeout(() => fail(TIMED_OUT), timeoutMs);
			const watch = setInterval(() => {
				if (reader.memory() > maxMemory)
					fail("This file needs too much memory to read.");
			}, pollMs);
			waiting = {
				end,
				message(data) {
					const parsed = reply.safeParse(data);
					if (!parsed.success || parsed.data.id !== id)
						return fail("The file could not be read.");
					if ("done" in parsed.data) {
						const { kind } = parsed.data;
						// An export's reply names its kind, and no other does.
						if (!kind === (job.source === "export"))
							return fail("The file could not be read.");
						return end({ events, ...(kind && { kind }) });
					}
					if ("error" in parsed.data) return end({ error: parsed.data.error });
					try {
						held += JSON.stringify(parsed.data.event).length;
					} catch {
						// Longer than a string can be.
						held = Number.POSITIVE_INFINITY;
					}
					if (held > maxResult)
						return fail("This file holds too much to import at once.");
					// Zod types an absent field as possibly `undefined`; it is the same.
					events.push(parsed.data.event as SourceEvent);
				},
			};
			try {
				reader.send({ ...job, id });
			} catch {
				fail(STOPPED_ON_FILE);
			}
		});
	}

	const stopped: Read = { error: "Reading was stopped." };

	return {
		read(job: Omit<Job, "id">): Promise<Read> {
			const asked = closed;
			const next = queue.then(() => (asked === closed ? one(job) : stopped));
			// A spawn that throws must not stop the files after it.
			// Resolves to nothing, so main does not hold the last file's results.
			queue = next.then(
				() => {},
				() => {},
			);
			return next.catch(() => ({ error: NOT_STARTED }));
		},
		/** Ends the read under way and any waiting, and stops the process. */
		close() {
			closed++;
			drop();
			waiting?.end(stopped);
		},
	};
}
