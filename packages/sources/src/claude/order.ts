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

interface Timed {
	message: Message;
	at: [number, string];
	own: boolean;
}

/**
 * Some exports list the newest first and link no parents. Where a moment's
 * messages start with an answer, each is put after the question beside it.
 */
function questionsFirst(timed: Timed[]): Message[] {
	const ordered: Message[] = [];
	let answerFirst = false;
	for (let i = 0; i < timed.length; i++) {
		const [a, b, before] = [timed[i], timed[i + 1], timed[i - 1]];
		if (!a) continue;
		const moment = (other?: Timed) =>
			!!other?.own &&
			a.own &&
			other.at[0] === a.at[0] &&
			other.at[1] === a.at[1];
		if (!moment(before)) answerFirst = a.message.sender === "assistant";
		if (
			answerFirst &&
			// An answer right after a question is that question's.
			ordered.at(-1)?.sender !== "human" &&
			b &&
			moment(b) &&
			a.message.sender === "assistant" &&
			b.message.sender === "human" &&
			!a.message.parent_message_uuid &&
			!b.message.parent_message_uuid
		) {
			ordered.push(b.message, a.message);
			i++;
		} else ordered.push(a.message);
	}
	return ordered;
}

/**
 * By time, and never a reply before what it answers. A message without a time
 * stays beside the one listed before it.
 */
export function inOrder(messages: Message[]): Message[] {
	let last: [number, string] = [0, ""];
	const timed = messages
		.map((message) => {
			const own = time(message.created_at);
			last = own ?? last;
			return { message, at: last, own: !!own };
		})
		.sort((a, b) => a.at[0] - b.at[0] || a.at[1].localeCompare(b.at[1]));
	const sorted = questionsFirst(timed);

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
