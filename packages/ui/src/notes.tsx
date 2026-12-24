import type { NoteId } from "@scrubjay/core";
import { useCallback } from "react";
import { type Client, useLoad } from "./client.ts";
import { dayKey, dayName, writerName } from "./format.ts";
import { SafeMarkdown } from "./markdown.tsx";
import { usePages } from "./pages.ts";
import { Notice, Page, Row } from "./parts.tsx";
import type { Route } from "./route.ts";
import { VirtualList } from "./virtual-list.tsx";

const KINDS = { daily: "Daily note", summary: "Summary", note: "Note" };

const loadNotes = async (client: Client, cursor: string | undefined) => {
	const page = await client.call("notes.list", { cursor });
	return { items: page.notes, nextCursor: page.nextCursor };
};

export function NoteList({
	client,
	onOpen,
}: {
	client: Client;
	onOpen: (route: Route) => void;
}) {
	const pages = usePages(client, loadNotes);
	if (pages.failed && !pages.items?.length)
		return <Notice onRetry={pages.retry}>Couldn't load notes.</Notice>;
	if (!pages.items) return <Notice>Loading…</Notice>;
	if (pages.items.length === 0) return <Notice>No notes yet.</Notice>;
	return (
		<>
			{pages.failed && (
				<Notice onRetry={pages.retry}>Couldn't load more.</Notice>
			)}
			<VirtualList
				label="Notes"
				items={pages.items}
				itemKey={(note) => note.id}
				estimate={33}
				onEnd={pages.failed ? undefined : pages.more}
				render={(note) => (
					<Row
						title={note.title}
						detail={KINDS[note.kind]}
						onClick={() => onOpen({ view: "note", id: note.id })}
					/>
				)}
			/>
		</>
	);
}

export function NotePage({
	client,
	id,
	now,
	onBack,
}: {
	client: Client;
	id: NoteId;
	now: Date;
	onBack: () => void;
}) {
	const load = useCallback(
		(client: Client) => client.call("notes.get", { id }),
		[id],
	);
	const { data, failed, retry } = useLoad(client, load);
	return (
		<Page onBack={onBack}>
			{!data && failed && (
				<Notice onRetry={retry}>Couldn't open this note.</Notice>
			)}
			{!data && !failed && <Notice>Loading…</Notice>}
			{data && (
				<>
					<h1 className="font-bold text-[26px] tracking-tight">
						{data.note.title}
					</h1>
					<p className="pb-4 text-secondary">
						{KINDS[data.note.kind]} · written by{" "}
						{writerName(data.note.written_by)} ·{" "}
						{dayName(dayKey(new Date(data.note.updated_at)), now)}
					</p>
					<SafeMarkdown text={data.note.body} />
				</>
			)}
		</Page>
	);
}
