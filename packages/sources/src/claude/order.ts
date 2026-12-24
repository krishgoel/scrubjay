import { isoTime } from "../events.ts";
import type { Message } from "./schema.ts";

/** Seconds, then the digits after them: `Date` would lose the microseconds. */
function time(value: unknown): [number, string] | undefined {
	const iso = isoTime(value);
	if (!iso) return undefined;
	const digits = typeof value === "string" && /\.(\d+)/.exec(value)?.[1];
	return [
		Math.floor(Date.parse(iso) / 1000),
		(digits || iso.slice(20, 23)).padEnd(9, "0"),
	];
}

/**
 * By time, and never a reply before what it answers. A message without a time
 * stays beside the one listed before it.
 */
export function inOrder(messages: Message[]): Message[] {
	let last: [number, string] = [0, ""];
	const sorted = messages
		.map((message) => {
			last = time(message.created_at) ?? last;
			return { message, at: last };
		})
		.sort((a, b) => a.at[0] - b.at[0] || a.at[1].localeCompare(b.at[1]))
		.map(({ message }) => message);

	const byId = new Map<unknown, Message>(sorted.map((m) => [m.uuid, m]));
	const done = new Set<Message>();
	const ordered: Message[] = [];
	for (const start of sorted) {
		const chain: Message[] = [];
		let next: Message | undefined = start;
		while (next && !done.has(next)) {
			done.add(next);
			chain.push(next);
			const parent: string | undefined = next.parent_message_uuid;
			next = parent ? byId.get(parent) : undefined;
		}
		for (const message of chain.reverse()) ordered.push(message);
	}
	return ordered;
}
