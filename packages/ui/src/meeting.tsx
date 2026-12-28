import type { DesktopOutput, Note } from "@scrubjay/core";
import { useCallback } from "react";
import { type Client, useLoad } from "./client.ts";
import { EditForm, useDraft } from "./editor.tsx";
import { noteEdit } from "./edits.ts";
import { dayKey, dayName, writerName } from "./format.ts";
import { SafeMarkdown } from "./markdown.tsx";
import { STATUS } from "./memory.tsx";
import { Versions } from "./notes.tsx";
import { Row } from "./parts.tsx";
import type { Route } from "./route.ts";
import { useAction } from "./use-action.ts";

export type Found = DesktopOutput<"record.get">;

/** The owner's own note on a meeting, and everything written about it besides. */
export function splitNotes(notes: Note[]) {
	const mine = notes.find(
		(note) => note.kind === "note" && note.written_by === "owner",
	);
	return { mine, others: notes.filter((note) => note !== mine) };
}

/** Text that opens its editor when clicked, with a button for the keyboard. */
function Editable({
	label,
	focus,
	onEdit,
	children,
}: {
	label: string;
	focus: boolean;
	onEdit: () => void;
	children: React.ReactNode;
}) {
	return (
		<>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: the button below does the same. */}
			{/* biome-ignore lint/a11y/useKeyWithClickEvents: the button below does the same. */}
			<div
				className="reading"
				onClick={(event) => {
					// A link is for following, and a selection for copying.
					if ((event.target as Element).closest("a, button")) return;
					if (!window.getSelection()?.toString()) onEdit();
				}}
			>
				{children}
			</div>
			<button
				type="button"
				className="button mt-1"
				// biome-ignore lint/a11y/noAutofocus: back where the form was opened.
				autoFocus={focus}
				onClick={onEdit}
			>
				{label}
			</button>
		</>
	);
}

function MyNotes({
	client,
	record,
	note,
}: {
	client: Client;
	record: Found["record"];
	note: Note | undefined;
}) {
	const action = useAction();
	const [draft, setDraft, edited, saved] = useDraft<{
		base: Note | undefined;
		body: string;
	}>(`mine:${record.id}`);
	const open = () => setDraft({ base: note, body: note?.body ?? "" });
	if (draft)
		return (
			<EditForm
				escapeCancels
				busy={action.busy}
				error={action.error}
				ready={draft.body.trim() !== ""}
				changed={draft.body !== (draft.base?.body ?? "")}
				onSave={() =>
					action.run(async () => {
						const { base, body } = draft;
						await client.call(
							"notes.save",
							base
								? noteEdit(base, { title: base.title, body })
								: {
										kind: "note",
										title: `Notes: ${record.title}`.slice(0, 300),
										body,
										record_id: record.id,
									},
						);
						saved(draft);
					})
				}
				onCancel={() => setDraft(undefined)}
			>
				<textarea
					className="field reading h-auto! py-2"
					aria-label="My notes"
					rows={8}
					maxLength={20_000}
					// biome-ignore lint/a11y/noAutofocus: editing was just asked for.
					autoFocus
					value={draft.body}
					onChange={(event) => setDraft({ ...draft, body: event.target.value })}
				/>
			</EditForm>
		);
	if (!note)
		return (
			<button type="button" className="button" onClick={open}>
				Add a note
			</button>
		);
	return (
		<Editable label="Edit my notes" focus={edited} onEdit={open}>
			<SafeMarkdown text={note.body} />
		</Editable>
	);
}

/** An AI summary, or another note on the meeting, with its earlier versions. */
function Summary({
	client,
	note,
	now,
}: {
	client: Client;
	note: Note;
	now: Date;
}) {
	const load = useCallback(
		(client: Client) => client.call("notes.get", { id: note.id }),
		[note.id],
	);
	const { data } = useLoad(client, load);
	const action = useAction();
	// The same draft as on the note's own page.
	const [draft, setDraft, edited, saved] = useDraft<{
		base: Note;
		title: string;
		body: string;
	}>(note.id);
	const save = (base: Note, text: { title: string; body: string }) =>
		client.call("notes.save", noteEdit(base, text));
	const day = (time: string) => dayName(dayKey(new Date(time)), now);
	if (draft)
		return (
			<EditForm
				escapeCancels
				busy={action.busy}
				error={action.error}
				ready={draft.title.trim() !== ""}
				changed={draft.body !== draft.base.body}
				onSave={() =>
					action.run(async () => {
						await save(draft.base, draft);
						saved(draft);
					})
				}
				onCancel={() => setDraft(undefined)}
			>
				<textarea
					className="field reading h-auto! py-2"
					aria-label="Summary"
					rows={12}
					maxLength={20_000}
					// biome-ignore lint/a11y/noAutofocus: editing was just asked for.
					autoFocus
					value={draft.body}
					onChange={(event) => setDraft({ ...draft, body: event.target.value })}
				/>
			</EditForm>
		);
	return (
		<div className="pb-3">
			<Editable
				label="Edit summary"
				focus={edited}
				onEdit={() =>
					setDraft({ base: note, title: note.title, body: note.body })
				}
			>
				<SafeMarkdown text={note.body} />
			</Editable>
			<p className="caption pt-1">
				Written by {writerName(note.written_by)} · {day(note.updated_at)}
			</p>
			{action.failed && (
				<p role="alert" className="text-danger-text">
					{action.error}
				</p>
			)}
			{data && (
				<Versions
					note={data.note}
					day={day}
					disabled={action.busy}
					onRestore={(old) => action.run(() => save(data.note, old))}
				/>
			)}
		</div>
	);
}

/** The Notes tab: the owner's notes, the AI's summary, then what was remembered. */
export function MeetingNotes({
	client,
	found,
	now,
	onOpen,
}: {
	client: Client;
	found: Found;
	now: Date;
	onOpen: (route: Route) => void;
}) {
	const { mine, others } = splitNotes(found.notes);
	return (
		<div className="page-gutter min-h-0 flex-1 overflow-y-auto">
			<div className="column px-3 pb-12">
				<h2 className="label px-0">My notes</h2>
				<MyNotes client={client} record={found.record} note={mine} />
				{others.length > 0 && <h2 className="label px-0">AI summary</h2>}
				{others.map((note) => (
					<Summary key={note.id} client={client} note={note} now={now} />
				))}
				{/* Its heading and rows bring their own padding. */}
				<div className="-mx-3">
					<MemoryRows memories={found.memories} onOpen={onOpen} />
				</div>
			</div>
		</div>
	);
}

export function MemoryRows({
	memories,
	onOpen,
}: {
	memories: Found["memories"];
	onOpen: (route: Route) => void;
}) {
	if (memories.length === 0) return null;
	return (
		<>
			<h2 className="label">Memories</h2>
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
		</>
	);
}
