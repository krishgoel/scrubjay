import type { SourceKind, StoredRecord } from "@scrubjay/core";

export const SOURCE_NAMES: Record<SourceKind, string> = {
	littlebird: "Littlebird",
	chatgpt: "ChatGPT",
	claude: "Claude",
	grok: "Grok",
	claude_code: "Claude Code",
	codex: "Codex",
	pocket: "Pocket",
	wispr: "Wispr Flow",
};

/** The local calendar day, as `YYYY-MM-DD`. */
export function dayKey(date: Date) {
	const two = (n: number) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** "45 min", "1 hr 5 min", or nothing for a chat with no end. */
export function duration({
	started_at,
	ended_at,
}: Pick<StoredRecord, "started_at" | "ended_at">) {
	if (!ended_at) return "";
	const minutes = Math.max(
		1,
		Math.round((Date.parse(ended_at) - Date.parse(started_at)) / 60_000),
	);
	const hours = Math.floor(minutes / 60);
	if (!hours) return `${minutes} min`;
	return minutes % 60 ? `${hours} hr ${minutes % 60} min` : `${hours} hr`;
}

export function ago(time: string, now: Date) {
	const minutes = Math.floor((now.getTime() - Date.parse(time)) / 60_000);
	if (minutes < 1) return "just now";
	if (minutes < 60) return `${minutes}m ago`;
	if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h ago`;
	return `${Math.floor(minutes / 60 / 24)}d ago`;
}

export const timeOfDay = (time: string) =>
	new Date(time).toLocaleTimeString(undefined, {
		hour: "2-digit",
		minute: "2-digit",
	});

/** "Today", "Yesterday", or the date. `day` is `YYYY-MM-DD`. */
export function dayName(day: string, now: Date) {
	const yesterday = new Date(now);
	yesterday.setDate(now.getDate() - 1);
	if (day === dayKey(now)) return "Today";
	if (day === dayKey(yesterday)) return "Yesterday";
	const date = new Date(`${day}T12:00:00`);
	return date.toLocaleDateString(undefined, {
		weekday: "long",
		day: "numeric",
		month: "long",
		...(date.getFullYear() !== now.getFullYear() && { year: "numeric" }),
	});
}

/** A note's or memory's `written_by`, for people. */
export const writerName = (writtenBy: string) =>
	({ owner: "you", routine: "your routine" })[writtenBy] ?? writtenBy;
