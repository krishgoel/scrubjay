import type { DesktopOutput, Note, NoteId } from "@scrubjay/core";
import { useCallback } from "react";
import { type Client, useLoad } from "./client.ts";
import { EditForm, useDraft } from "./editor.tsx";
import { noteEdit } from "./edits.ts";
import { dayKey, dayName, writerName } from "./format.ts";
import { SafeMarkdown } from "./markdown.tsx";
import { usePages } from "./pages.ts";
import { ListNotice, Notice, Page, Row } from "./parts.tsx";
import type { Route } from "./route.ts";
import { useAction } from "./use-action.ts";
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
		return <ListNotice onRetry={pages.retry}>Couldn't load notes.</ListNotice>;
	if (!pages.items) return <ListNotice>Loading…</ListNotice>;
	if (pages.items.length === 0) return <ListNotice>No notes yet.</ListNotice>;
	return (
		<>
			{pages.failed && (
				<ListNotice onRetry={pages.retry}>Couldn't load more.</ListNotice>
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

export function Versions({
	note,
	day,
	disabled,
	onRestore,
}: {
	note: DesktopOutput<"notes.get">["note"];
	day: (time: string) => string;
	disabled: boolean;
	onRestore: (old: { title: string; body: string }) => void;
}) {
	if (note.history.length < 2) return null;
	return (
		<>
			<h3 className="label px-0">Earlier versions</h3>
			<ol>
				{[...note.history]
					.reverse()
					.filter((old) => old.version < note.version)
					.map((old) => (
						<li key={old.version} className="py-1.5">
							<details>
								<summary>
									{old.title}
									<span className="pl-2 text-tertiary">
										{writerName(old.written_by)} · {day(old.created_at)}
									</span>
								</summary>
								<p className="selectable whitespace-pre-wrap py-2 text-secondary">
									{old.body}
								</p>
								<button
									type="button"
									className="button"
									disabled={disabled}
									onClick={() => onRestore(old)}
								>
									Restore this version
								</button>
							</details>
						</li>
					))}
			</ol>
		</>
	);
}

export function NotePage({
	client,
	id,
	now,
}: {
	client: Client;
	id: NoteId;
	now: Date;
}) {
	const load = useCallback(
		(client: Client) => client.call("notes.get", { id }),
		[id],
	);
	const { data, failed, retry } = useLoad(client, load);
	const action = useAction();
	// The version the edit started from, so a newer one is never overwritten.
	const [draft, setDraft, edited, saved] = useDraft<{
		base: Note;
		title: string;
		body: string;
	}>(id);
	const day = (time: string) => dayName(dayKey(new Date(time)), now);
	// An imported summary can arrive first, and can't be saved without its meeting.
	const unlinked =
		data?.note.kind === "summary" && data.note.record_id === null;
	const save = (base: Note, text: { title: string; body: string }) =>
		client.call("notes.save", noteEdit(base, text));
	return (
		<Page>
			{!data && failed && (
				<Notice onRetry={retry}>Couldn't open this note.</Notice>
			)}
			{!data && !failed && <Notice>Loading…</Notice>}
			{data && draft && (
				<EditForm
					busy={action.busy}
					error={action.error}
					ready={draft.title.trim() !== ""}
					changed={
						draft.title !== draft.base.title || draft.body !== draft.base.body
					}
					onSave={() =>
						action.run(async () => {
							await save(draft.base, draft);
							saved(draft);
						})
					}
					onCancel={() => setDraft(undefined)}
				>
					<input
						className="field"
						aria-label="Title"
						maxLength={300}
						// biome-ignore lint/a11y/noAutofocus: Edit was just pressed.
						autoFocus
						value={draft.title}
						onChange={(event) =>
							setDraft({ ...draft, title: event.target.value })
						}
					/>
					<textarea
						className="field reading h-auto! py-2"
						aria-label="Text"
						rows={14}
						maxLength={20_000}
						value={draft.body}
						onChange={(event) =>
							setDraft({ ...draft, body: event.target.value })
						}
					/>
				</EditForm>
			)}
			{data && !draft && (
				<>
					<h1 className="title selectable">{data.note.title}</h1>
					<p className="caption">
						{KINDS[data.note.kind]} · written by{" "}
						{writerName(data.note.written_by)} · {day(data.note.updated_at)}
					</p>
					<div className="pt-3 pb-4">
						<button
							type="button"
							className="button"
							// biome-ignore lint/a11y/noAutofocus: back where the form was opened.
							autoFocus={edited}
							disabled={unlinked}
							onClick={() => {
								const { history: _, ...base } = data.note;
								setDraft({ base, title: base.title, body: base.body });
							}}
						>
							Edit
						</button>
						{unlinked && (
							<p className="pt-2 text-secondary">
								You can edit this summary once its meeting is imported.
							</p>
						)}
						{action.failed && (
							<p role="alert" className="pt-2 text-danger-text">
								{action.error}
							</p>
						)}
					</div>
					<div className="reading selectable">
						<SafeMarkdown text={data.note.body} />
					</div>
					<Versions
						note={data.note}
						day={day}
						disabled={action.busy || unlinked}
						onRestore={(old) => action.run(() => save(data.note, old))}
					/>
				</>
			)}
		</Page>
	);
}
