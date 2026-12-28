import type { Note, ProjectId, RecordKind, StoredRecord } from "@scrubjay/core";
import { useCallback, useEffect } from "react";
import type { Client } from "./client.ts";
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
import { ListNotice, Row } from "./parts.tsx";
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

const loadDaily = async (client: Client, cursor: string | undefined) => {
	const page = await client.call("notes.list", { kind: "daily", cursor });
	return { items: page.notes, nextCursor: page.nextCursor };
};
const noNotes = async () => ({ items: [], nextCursor: null });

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
	const notes = usePages(client, daily ? loadDaily : noNotes);
	// Read daily notes back as far as the records shown.
	const oldest = pages.items?.at(-1)?.started_at;
	const reached = notes.items?.at(-1)?.day;
	const behind =
		!!oldest &&
		!!reached &&
		reached > dayKey(new Date(oldest)) &&
		notes.hasMore;
	const { more, failed: notesFailed } = notes;
	// biome-ignore lint/correctness/useExhaustiveDependencies: `reached` moving asks for the next page.
	useEffect(() => {
		if (behind && !notesFailed) more();
	}, [behind, notesFailed, more, reached]);

	// The list asks again only when this changes. A page of hidden rows changes no
	// row, so what has loaded is part of it.
	const loaded = pages.items?.length;
	const noted = notes.items?.length;
	// biome-ignore lint/correctness/useExhaustiveDependencies: see above.
	const end = useCallback(() => {
		if (pages.hasMore) pages.more();
		else if (!notesFailed) more();
	}, [loaded, noted, pages.hasMore, pages.more, notesFailed, more]);

	if (pages.failed && !pages.items?.length)
		return (
			<ListNotice onRetry={pages.retry}>
				Couldn't load your timeline.
			</ListNotice>
		);
	if (!pages.items || (!notes.items && !notes.failed))
		return <ListNotice>Loading…</ListNotice>;
	const records = daily
		? pages.items.filter((record) => record.origin !== "routine")
		: pages.items;
	const items = byDay(records, notes.items ?? [], !pages.hasMore);
	if (items.length === 0 && !pages.hasMore && !notes.hasMore && !notes.failed)
		return (
			<ListNotice>
				Nothing here yet. Meetings and chats appear as they sync.
			</ListNotice>
		);

	return (
		<>
			{notes.failed && (
				<ListNotice onRetry={notes.retry}>
					Couldn't load daily notes.
				</ListNotice>
			)}
			{pages.failed && (
				<ListNotice onRetry={pages.retry}>Couldn't load more.</ListNotice>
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
				onEnd={pages.failed ? undefined : end}
				render={(item) => {
					// Under the "Today" title, a "Today" heading would only repeat it.
					if (item.type === "day" && daily && item.day === dayKey(now))
						return <h2 className="sr-only">Today</h2>;
					if (item.type === "day")
						return <h2 className="label">{dayName(item.day, now)}</h2>;
					if (item.type === "note")
						return (
							<div className="pt-4 pb-1">
								<article className="mx-3 rounded-lg bg-surface px-3 py-2.5">
									<h3 className="caption">{item.note.title}</h3>
									<SafeMarkdown text={item.note.body} />
									<p className="caption pt-2">
										written by {writerName(item.note.written_by)}
									</p>
								</article>
							</div>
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
