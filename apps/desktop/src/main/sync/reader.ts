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

export type Read = { events: SourceEvent[] } | { error: string };

export function createReader({
	spawn,
	timeoutMs = 120_000,
	// Killed by us well before the heap runs out, which macOS would report.
	maxMemory = 1_500_000_000,
	pollMs = 100,
}: {
	spawn: () => Child;
	timeoutMs?: number;
	maxMemory?: number;
	pollMs?: number;
}) {
	let child: Child | undefined;
	let waiting: { message(data: unknown): void; exit(): void } | undefined;
	let queue: Promise<unknown> = Promise.resolve();
	let last = 0;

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
				waiting?.exit();
			},
		);
		return started;
	}

	function close() {
		const old = child;
		child = undefined;
		old?.kill();
	}

	function one(job: Omit<Job, "id">): Promise<Read> {
		const id = ++last;
		const reader = child ?? start();
		const events: SourceEvent[] = [];
		return new Promise((resolve) => {
			const finish = (result: Read) => {
				clearTimeout(timer);
				clearInterval(watch);
				waiting = undefined;
				resolve(result);
			};
			const fail = (error: string) => {
				close();
				finish({ error });
			};
			const timer = setTimeout(
				() => fail("Reading this file took too long."),
				timeoutMs,
			);
			const watch = setInterval(() => {
				if (reader.memory() > maxMemory)
					fail("This file needs too much memory to read.");
			}, pollMs);
			waiting = {
				message(data) {
					const parsed = reply.safeParse(data);
					if (!parsed.success || parsed.data.id !== id)
						fail("The file could not be read.");
					// Zod types an absent field as possibly `undefined`; it is the same.
					else if ("event" in parsed.data)
						events.push(parsed.data.event as SourceEvent);
					else if ("done" in parsed.data) finish({ events });
					else finish({ error: parsed.data.error });
				},
				exit: () => finish({ error: "The reader stopped on this file." }),
			};
			reader.send({ ...job, id });
		});
	}

	return {
		read(job: Omit<Job, "id">): Promise<Read> {
			const next = queue.then(() => one(job));
			// A spawn that throws must not stop the files after it.
			queue = next.catch(() => {});
			return next.catch(() => ({ error: "The reader could not start." }));
		},
		close,
	};
}
