import type {
	ProjectId,
	RecordKind,
	SourceKind,
	StoredRecord,
} from "@scrubjay/core";
import { useCallback } from "react";
import type { Client } from "./client.ts";
import {
	dayKey,
	dayName,
	duration,
	SOURCE_NAMES,
	timeOfDay,
} from "./format.ts";
import { usePages } from "./pages.ts";
import { ListNotice, Row } from "./parts.tsx";
import type { Route } from "./route.ts";
import { VirtualList } from "./virtual-list.tsx";

export interface Filter {
	kind?: RecordKind | undefined;
	project?: ProjectId | undefined;
	source?: SourceKind | undefined;
}

type Item =
	| { type: "day"; day: string }
	| { type: "record"; record: StoredRecord };

/** Day headings, each followed by its records, newest first. */
function byDay(records: StoredRecord[]) {
	let last = "";
	return records.flatMap((record): Item[] => {
		const day = dayKey(new Date(record.started_at));
		const heading: Item[] = day === last ? [] : [{ type: "day", day }];
		last = day;
		return [...heading, { type: "record", record }];
	});
}

export function Timeline({
	client,
	filter,
	now,
	onOpen,
}: {
	client: Client;
	filter: Filter;
	now: Date;
	onOpen: (route: Route) => void;
}) {
	const { kind, project, source } = filter;
	const load = useCallback(
		async (client: Client, cursor: string | undefined) => {
			const page = await client.call("timeline.list", {
				kind,
				project,
				source,
				cursor,
			});
			if (source && page.records.some((record) => record.source !== source)) {
				throw new Error("The source filter was not applied.");
			}
			return { items: page.records, nextCursor: page.nextCursor };
		},
		[kind, project, source],
	);
	const pages = usePages(client, load);

	if (pages.failed && !pages.items?.length)
		return (
			<ListNotice onRetry={pages.retry}>
				Couldn't load your timeline.
			</ListNotice>
		);
	if (!pages.items) return <ListNotice>Loading…</ListNotice>;
	if (pages.items.length === 0 && !pages.hasMore)
		return (
			<ListNotice>
				{source
					? `Nothing here from ${SOURCE_NAMES[source]}.`
					: "Nothing here yet. Meetings and chats appear as they sync."}
			</ListNotice>
		);

	return (
		<>
			{pages.failed && (
				<ListNotice onRetry={pages.retry}>Couldn't load more.</ListNotice>
			)}
			<VirtualList
				label="Timeline"
				items={byDay(pages.items)}
				itemKey={(item) => (item.type === "day" ? item.day : item.record.id)}
				estimate={33}
				onEnd={pages.failed ? undefined : pages.more}
				render={(item) =>
					item.type === "day" ? (
						<h2 className="label">{dayName(item.day, now)}</h2>
					) : (
						<Row
							lead={timeOfDay(item.record.started_at)}
							title={item.record.title}
							detail={[SOURCE_NAMES[item.record.source], duration(item.record)]
								.filter(Boolean)
								.join(" · ")}
							onClick={() => onOpen({ view: "record", id: item.record.id })}
						/>
					)
				}
			/>
		</>
	);
}
