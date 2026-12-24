import type { RecordId, RecordPart } from "@scrubjay/core";
import { memo, useCallback } from "react";
import { type Client, useLoad } from "./client.ts";
import {
	dayKey,
	dayName,
	duration,
	SOURCE_NAMES,
	timeOfDay,
} from "./format.ts";
import { ExternalLink, SafeMarkdown } from "./markdown.tsx";
import { STATUS } from "./memory.tsx";
import { Notice, Page, Row } from "./parts.tsx";
import type { Route } from "./route.ts";
import { VirtualList } from "./virtual-list.tsx";

const Part = memo(function Part({
	part,
	colour,
}: {
	part: RecordPart;
	/** Set where the speaker changes, which is where the name is written. */
	colour: number | undefined;
}) {
	return (
		<div className="grid grid-cols-[3.25rem_minmax(0,1fr)] gap-x-3 px-3 py-2">
			<span
				className={`whitespace-nowrap text-right text-[12px] text-tertiary leading-[18px] tabular-nums ${colour ? "" : "pt-[3px]"}`}
			>
				{part.at && timeOfDay(part.at)}
			</span>
			<div className="min-w-0">
				{colour && (
					<p
						className="font-medium text-[12px] capitalize leading-[18px]"
						style={{ color: `var(--speaker-${colour})` }}
					>
						{part.speaker}
					</p>
				)}
				<div className="reading">
					<SafeMarkdown text={part.text} />
				</div>
			</div>
		</div>
	);
});

/** The parts, each with a colour where its speaker starts talking. */
function labelled(parts: RecordPart[]) {
	const speakers = [...new Set(parts.map((part) => part.speaker))];
	return parts.map((part, index) => ({
		part,
		colour:
			parts[index - 1]?.speaker === part.speaker
				? undefined
				: (speakers.indexOf(part.speaker) % 6) + 1,
	}));
}

/** One meeting or chat, with what was learned from it alongside. */
export function Reader({
	client,
	id,
	now,
	onOpen,
}: {
	client: Client;
	id: RecordId;
	now: Date;
	onOpen: (route: Route) => void;
}) {
	const load = useCallback(
		(client: Client) => client.call("record.get", { id }),
		[id],
	);
	const { data, failed, retry } = useLoad(client, load);
	if (!data)
		return (
			<Page>
				{failed ? (
					<Notice onRetry={retry}>Couldn't open this.</Notice>
				) : (
					<Notice>Loading…</Notice>
				)}
			</Page>
		);
	const { record, notes, memories } = data;
	const day = dayName(dayKey(new Date(record.started_at)), now);
	return (
		<div className="flex h-full min-h-0">
			<div className="flex min-w-0 flex-1 flex-col">
				{/* The same box as the transcript, so their left edges line up. */}
				<header className="page-gutter shrink-0 overflow-hidden pt-2 pb-3">
					<div className="column flex flex-col gap-1 px-3">
						<h1 className="title">{record.title || "Untitled"}</h1>
						<p className="caption">
							{[
								SOURCE_NAMES[record.source],
								`${day}, ${timeOfDay(record.started_at)}`,
								duration(record),
								[...new Set(record.participants)].join(", "),
							]
								.filter(Boolean)
								.join(" · ")}
						</p>
						{record.url && (
							<p>
								<ExternalLink href={record.url}>Open original</ExternalLink>
							</p>
						)}
					</div>
				</header>
				{record.parts.length === 0 ? (
					<Notice>Nothing was captured in this one.</Notice>
				) : (
					<VirtualList
						label="Transcript"
						items={labelled(record.parts)}
						itemKey={({ part }) => part.part_id}
						estimate={60}
						render={(item) => <Part {...item} />}
					/>
				)}
			</div>
			{(notes.length > 0 || memories.length > 0) && (
				<aside
					aria-label="Notes and memories"
					className="w-64 shrink-0 [&_.row>span]:whitespace-normal overflow-y-auto border-line border-l px-1 pb-6"
				>
					{notes.length > 0 && <h2 className="label">AI notes</h2>}
					{notes.map((note) => (
						<div key={note.id} className="px-3 pb-3">
							<SafeMarkdown text={note.body} />
						</div>
					))}
					{memories.length > 0 && <h2 className="label">Memories</h2>}
					<ul>
						{memories.map((memory) => (
							<li key={memory.id}>
								<Row
									title={memory.statement}
									detail={STATUS[memory.status]}
									marked
									onClick={() => onOpen({ view: "memory", id: memory.id })}
								/>
							</li>
						))}
					</ul>
				</aside>
			)}
		</div>
	);
}
