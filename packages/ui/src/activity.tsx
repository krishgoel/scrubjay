import type { DesktopOutput, ProjectId, SourceKind } from "@scrubjay/core";
import { useCallback, useEffect } from "react";
import { type Client, useLoad } from "./client.ts";
import {
	dayKey,
	dayName,
	duration,
	SOURCE_NAMES,
	timeOfDay,
	writerName,
} from "./format.ts";
import { ChatIcon, MeetingsIcon, MemoryIcon, NoteIcon } from "./icons.tsx";
import { usePages } from "./pages.ts";
import { ListNotice } from "./parts.tsx";
import type { Route } from "./route.ts";
import { VirtualList } from "./virtual-list.tsx";

type Entry = DesktopOutput<"activity.list">["entries"][number];

// Only for names, so the list still shows where this can't be read.
const loadClients = (client: Client) => client.call("connect.list", {});

/** What one entry is, what it says about itself, and where it leads. */
export function show(entry: Entry, names: Map<string, string> | undefined) {
	if (entry.type === "record") {
		const meeting = entry.kind === "meeting";
		return {
			Icon: meeting ? MeetingsIcon : ChatIcon,
			title: entry.title,
			label: [
				meeting ? "Meeting" : "AI chat",
				SOURCE_NAMES[entry.source],
				duration(entry),
			]
				.filter(Boolean)
				.join(" · "),
			to: { view: "record", id: entry.id } as Route,
		};
	}
	// A client's id means nothing to anyone, so it is never shown.
	// Until the names are read, who did it is left out rather than guessed.
	const by =
		entry.by === "owner" || entry.by === "routine"
			? writerName(entry.by)
			: names && (names.get(entry.by) ?? "an AI");
	const memory = entry.type === "memory";
	return {
		Icon: memory ? MemoryIcon : NoteIcon,
		title: memory ? entry.statement : entry.title,
		label: `${memory ? "Memory" : "Note"} ${entry.what}${by ? ` by ${by}` : ""}`,
		// A meeting's note is read on its meeting.
		to: (memory
			? { view: "memory", id: entry.id }
			: entry.record_id
				? { view: "record", id: entry.record_id }
				: { view: "note", id: entry.id }) as Route,
	};
}

/** Day headings, then everything that happened on each, newest first. */
function byDay(entries: Entry[]) {
	let last = "";
	return entries.flatMap((entry) => {
		const day = dayKey(new Date(entry.at));
		const heading = day === last ? [] : [{ day }];
		last = day;
		return [...heading, { entry }];
	});
}

export function Activity({
	client,
	project,
	source,
	now,
	onOpen,
	onNewNote,
}: {
	project?: ProjectId | undefined;
	source?: SourceKind | undefined;
	client: Client;
	now: Date;
	onOpen: (route: Route) => void;
	onNewNote: () => void;
}) {
	const load = useCallback(
		async (client: Client, cursor: string | undefined) => {
			const page = await client.call("activity.list", {
				project,
				source,
				cursor,
			});
			// Older versions of the database ignore the source parameter.
			if (
				source &&
				page.entries.some(
					(entry) => entry.type !== "record" || entry.source !== source,
				)
			) {
				throw new Error("The database did not apply the source filter.");
			}
			return { items: page.entries, nextCursor: page.nextCursor };
		},
		[project, source],
	);
	const pages = usePages(client, load);
	const connected = useLoad(client, loadClients);
	// A page can hold nothing this app can show while older ones remain.
	const hollow = pages.items?.length === 0 && pages.hasMore && !pages.failed;
	const { more } = pages;
	// biome-ignore lint/correctness/useExhaustiveDependencies: `items` moving asks again.
	useEffect(() => {
		if (hollow) more();
	}, [hollow, more, pages.items]);
	if (pages.failed && !pages.items?.length)
		return (
			<ListNotice onRetry={pages.retry}>
				Couldn't load your activity.
			</ListNotice>
		);
	if (!pages.items || hollow) return <ListNotice>Loading…</ListNotice>;
	if (pages.items.length === 0 && !project && !source && !pages.failed)
		return (
			<section className="page-gutter pt-8" aria-labelledby="first-items">
				<div className="column px-3">
					<h2 id="first-items" className="font-semibold">
						Bring in your first conversation
					</h2>
					<p className="mt-2 text-secondary">
						Sync a source from your Mac or import a chat archive. Once an item
						appears here, use Search to find a phrase you remember.
					</p>
					<div className="mt-4 flex flex-wrap gap-2">
						<button
							type="button"
							className="button button-primary"
							onClick={() => onOpen({ view: "sources" })}
						>
							Open sources
						</button>
						<button type="button" className="button" onClick={onNewNote}>
							Write a note
						</button>
					</div>
				</div>
			</section>
		);
	if (pages.items.length === 0)
		return (
			<ListNotice>
				{source
					? `No activity from ${SOURCE_NAMES[source]}.`
					: "Nothing here yet. Meetings, chats and memories appear as they arrive."}
			</ListNotice>
		);
	const names =
		connected.data || connected.failed
			? new Map(connected.data?.clients.map((c) => [c.clientId, c.name]))
			: undefined;
	return (
		<>
			{pages.failed && (
				<ListNotice onRetry={pages.retry}>Couldn't load more.</ListNotice>
			)}
			<VirtualList
				label="Activity"
				items={byDay(pages.items)}
				itemKey={(item) =>
					"day" in item
						? item.day
						: `${item.entry.id} ${item.entry.at} ${"what" in item.entry ? item.entry.what : ""}`
				}
				estimate={52}
				onEnd={pages.failed ? undefined : pages.more}
				render={(item) => {
					if ("day" in item)
						return <h2 className="label">{dayName(item.day, now)}</h2>;
					const { Icon, title, label, to } = show(item.entry, names);
					return (
						<button
							type="button"
							className="row items-center!"
							onClick={() => onOpen(to)}
						>
							<span className="w-16 shrink-0 text-secondary tabular-nums">
								{timeOfDay(item.entry.at)}
							</span>
							<span className="shrink-0 text-secondary">
								<Icon />
							</span>
							<span className="min-w-0 flex-1">
								<span className="block truncate">{title || "Untitled"}</span>
								<span className="block truncate text-[12px] text-secondary">
									{label}
								</span>
							</span>
						</button>
					);
				}}
			/>
		</>
	);
}
