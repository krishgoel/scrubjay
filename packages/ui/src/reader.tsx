import type { Memory, RecordId, RecordPart } from "@scrubjay/core";
import { memo, useCallback } from "react";
import { type Client, useLoad } from "./client.ts";
import {
	dayKey,
	dayName,
	duration,
	SOURCE_NAMES,
	timeOfDay,
} from "./format.ts";
import { BackIcon } from "./icons.tsx";
import { ExternalLink, SafeMarkdown } from "./markdown.tsx";
import { STATUS } from "./memory.tsx";
import { Notice, Row } from "./parts.tsx";
import type { Route } from "./route.ts";
import { VirtualList } from "./virtual-list.tsx";

const Part = memo(function Part({ part }: { part: RecordPart }) {
	return (
		<div className="py-2.5">
			<p className="font-semibold capitalize">
				{part.speaker}
				{part.at && (
					<span className="pl-2 font-normal text-tertiary tabular-nums">
						{timeOfDay(part.at)}
					</span>
				)}
			</p>
			<SafeMarkdown text={part.text} />
		</div>
	);
});

/** What was learned from it, saying which of them isn't approved. */
export function LinkedMemories({
	memories,
	onOpen,
}: {
	memories: Memory[];
	onOpen: (route: Route) => void;
}) {
	return (
		<ul>
			{memories.map((memory) => (
				<li key={memory.id}>
					<Row
						title={memory.statement}
						detail={STATUS[memory.status]}
						onClick={() => onOpen({ view: "memory", id: memory.id })}
					/>
				</li>
			))}
		</ul>
	);
}

/** One meeting or chat, with what was learned from it alongside. */
export function Reader({
	client,
	id,
	now,
	onOpen,
	onBack,
}: {
	client: Client;
	id: RecordId;
	now: Date;
	onOpen: (route: Route) => void;
	onBack: () => void;
}) {
	const load = useCallback(
		(client: Client) => client.call("record.get", { id }),
		[id],
	);
	const { data, failed, retry } = useLoad(client, load);
	const back = (
		<button
			type="button"
			className="button button-ghost -ml-2.5 self-start"
			// biome-ignore lint/a11y/noAutofocus: keyboard users land inside the page they opened.
			autoFocus
			onClick={onBack}
		>
			<BackIcon />
			Back
		</button>
	);
	if (!data)
		return (
			<div className="flex flex-col px-6 py-3">
				{back}
				{failed ? (
					<Notice onRetry={retry}>Couldn't open this.</Notice>
				) : (
					<Notice>Loading…</Notice>
				)}
			</div>
		);
	const { record, notes, memories } = data;
	const day = dayName(dayKey(new Date(record.started_at)), now);
	return (
		<div className="flex h-full min-h-0">
			<div className="flex min-w-0 flex-1 flex-col">
				{/* The same box as the transcript, so their left edges line up. */}
				<header className="shrink-0 page-gutter overflow-hidden py-3">
					<div className="mx-auto flex max-w-[712px] flex-col gap-1">
						{back}
						<h1 className="pt-2 font-bold text-[26px] tracking-tight">
							{record.title || "Untitled"}
						</h1>
						<p className="text-secondary">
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
						items={record.parts}
						itemKey={(part) => part.part_id}
						estimate={60}
						render={(part) => <Part part={part} />}
					/>
				)}
			</div>
			<aside
				aria-label="Notes and memories"
				className="w-64 shrink-0 [&_.row>span]:whitespace-normal overflow-y-auto border-line border-l px-1 pb-6"
			>
				<h2 className="label">AI notes</h2>
				{notes.length === 0 && <p className="px-3 text-tertiary">None yet.</p>}
				{notes.map((note) => (
					<div key={note.id} className="px-3 pb-3">
						<SafeMarkdown text={note.body} />
					</div>
				))}
				<h2 className="label">Memories</h2>
				{memories.length === 0 && (
					<p className="px-3 text-tertiary">None yet.</p>
				)}
				<LinkedMemories memories={memories} onOpen={onOpen} />
			</aside>
		</div>
	);
}
