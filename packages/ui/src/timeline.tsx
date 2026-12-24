import type { Note, ProjectId, RecordKind, StoredRecord } from "@scrubjay/core";
import { useCallback } from "react";
import { type Client, useLoad } from "./client.ts";
import {
	dayKey,
	dayName,
	duration,
	SOURCE_NAMES,
	timeOfDay,
	writerName,
} from "./format.ts";
import { SafeMarkdown } from "./markdown.tsx";
import { usePages } from "./pages.ts";
import { Notice, Row } from "./parts.tsx";
import type { Route } from "./route.ts";
import { VirtualList } from "./virtual-list.tsx";

export interface Filter {
	kind?: RecordKind | undefined;
	project?: ProjectId | undefined;
}

type Item =
	| { type: "day"; day: string }
	| { type: "note"; note: Note }
	| { type: "record"; record: StoredRecord };

/** Day headings, each followed by its daily note and then its records, newest first. */
function byDay(records: StoredRecord[], notes: Note[], complete: boolean) {
	const days = new Map<string, Item[]>();
	const on = (day: string) => {
		const items = days.get(day) ?? [];
		days.set(day, items);
		return items;
	};
	for (const record of records)
		on(dayKey(new Date(record.started_at))).push({ type: "record", record });
	// A note older than what has loaded would sit above the records of its day.
	const oldest = [...days.keys()].sort()[0] ?? "";
	for (const note of notes)
		if (note.day && (complete || note.day >= oldest))
			on(note.day).unshift({ type: "note", note });
	return [...days]
		.sort(([a], [b]) => b.localeCompare(a))
		.flatMap(([day, items]): Item[] => [{ type: "day", day }, ...items]);
}

const loadDaily = (client: Client) =>
	client.call("notes.list", { kind: "daily" });
const noNotes = async () => ({ notes: [], nextCursor: null });

export function Timeline({
	client,
	filter,
	daily,
	now,
	onOpen,
}: {
	client: Client;
	filter: Filter;
	/** Show each day's note and leave out the routine's own chats. */
	daily: boolean;
	now: Date;
	onOpen: (route: Route) => void;
}) {
	const { kind, project } = filter;
	const load = useCallback(
		async (client: Client, cursor: string | undefined) => {
			const page = await client.call("timeline.list", {
				kind,
				project,
				cursor,
			});
			return { items: page.records, nextCursor: page.nextCursor };
		},
		[kind, project],
	);
	const pages = usePages(client, load);
	const notes = useLoad(client, daily ? loadDaily : noNotes);

	if (pages.failed && !pages.items?.length)
		return <Notice onRetry={pages.retry}>Couldn't load your timeline.</Notice>;
	if (!pages.items || (!notes.data && !notes.failed))
		return <Notice>Loading…</Notice>;
	const records = daily
		? pages.items.filter((record) => record.origin !== "routine")
		: pages.items;
	const items = byDay(records, notes.data?.notes ?? [], !pages.hasMore);
	if (items.length === 0 && !pages.hasMore)
		return (
			<Notice>Nothing here yet. Meetings and chats appear as they sync.</Notice>
		);

	return (
		<>
			{notes.failed && (
				<Notice onRetry={notes.retry}>Couldn't load daily notes.</Notice>
			)}
			{pages.failed && (
				<Notice onRetry={pages.retry}>Couldn't load more.</Notice>
			)}
			<VirtualList
				label="Timeline"
				items={items}
				itemKey={(item) =>
					item.type === "day"
						? item.day
						: item.type === "note"
							? item.note.id
							: item.record.id
				}
				estimate={33}
				onEnd={pages.failed ? undefined : pages.more}
				render={(item) => {
					// Under the "Today" title, a "Today" heading would only repeat it.
					if (item.type === "day" && daily && item.day === dayKey(now))
						return <h2 className="sr-only">Today</h2>;
					if (item.type === "day")
						return (
							<h2 className="px-2 pt-6 pb-2 font-semibold text-[15px]">
								{dayName(item.day, now)}
							</h2>
						);
					if (item.type === "note")
						return (
							<article className="mb-2 rounded-xl bg-surface px-4 py-3">
								<h3 className="font-semibold">{item.note.title}</h3>
								<SafeMarkdown text={item.note.body} />
								<p className="pt-2 text-tertiary">
									written by {writerName(item.note.written_by)}
								</p>
							</article>
						);
					return (
						<Row
							lead={timeOfDay(item.record.started_at)}
							title={item.record.title}
							detail={[SOURCE_NAMES[item.record.source], duration(item.record)]
								.filter(Boolean)
								.join(" · ")}
							onClick={() => onOpen({ view: "record", id: item.record.id })}
						/>
					);
				}}
			/>
		</>
	);
}
