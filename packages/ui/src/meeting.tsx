import type { DesktopOutput } from "@scrubjay/core";
import { useCallback, useState } from "react";
import { type Client, useLoad } from "./client.ts";
import { EditForm, useDraft } from "./editor.tsx";
import { noteEdit } from "./edits.ts";
import { dayKey, dayName, writerName } from "./format.ts";
import { ClockIcon, PencilIcon } from "./icons.tsx";
import { SafeMarkdown } from "./markdown.tsx";
import { STATUS } from "./memory.tsx";
import { Row } from "./parts.tsx";
import type { Route } from "./route.ts";
import { useAction } from "./use-action.ts";

export type Found = DesktopOutput<"record.get">;
type Note = Found["notes"][number];

/**
 * The owner's own note on a meeting, and everything written about it besides.
 * Who wrote it first decides: an AI's edit doesn't take it away.
 */
export function splitNotes(notes: Note[]) {
	const mine = notes.find(
		(note) => note.kind === "note" && note.created_by === "owner",
	);
	return { mine, others: notes.filter((note) => note !== mine) };
}

/** A section's name, with its small actions right after it. */
function Head({
	title,
	caption,
	children,
}: {
	title: string;
	caption?: string;
	children?: React.ReactNode;
}) {
	return (
		<div className="flex h-5 items-center gap-1">
			<h2 className="label p-0">{title}</h2>
			{caption && <span className="caption px-1 text-tertiary">{caption}</span>}
			{children}
		</div>
	);
}

function Action({
	label,
	children,
	...props
}: React.ComponentProps<"button"> & { label: string }) {
	return (
		<button
			type="button"
			className="inline-flex size-5 items-center justify-center rounded text-tertiary hover:text-foreground focus-visible:text-foreground"
			aria-label={label}
			title={label}
			{...props}
		>
			{children}
		</button>
	);
}

/** Text that opens its editor when clicked. The pencil does it by keyboard. */
function Editable({
	onEdit,
	children,
}: {
	onEdit: () => void;
	children: React.ReactNode;
}) {
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: the pencil does the same.
		// biome-ignore lint/a11y/useKeyWithClickEvents: the pencil does the same.
		<div
			className="editable reading"
			onClick={(event) => {
				// A link is for following, and a selection for copying.
				if ((event.target as Element).closest("a, button")) return;
				if (!window.getSelection()?.toString()) onEdit();
			}}
		>
			{children}
		</div>
	);
}

/** The text's own place, with Save and Cancel under it. */
function TextForm({
	label,
	body,
	action,
	ready,
	changed,
	onChange,
	onSave,
	onCancel,
}: {
	label: string;
	body: string;
	action: ReturnType<typeof useAction>;
	ready: boolean;
	changed: boolean;
	onChange: (body: string) => void;
	onSave: () => Promise<unknown>;
	onCancel: () => void;
}) {
	return (
		<EditForm
			busy={action.busy}
			error={action.error}
			ready={ready}
			changed={changed}
			onSave={() => action.run(onSave)}
			onCancel={onCancel}
		>
			<textarea
				className="editing reading"
				aria-label={label}
				placeholder="Write a note…"
				rows={1}
				maxLength={20_000}
				// biome-ignore lint/a11y/noAutofocus: editing was just asked for.
				autoFocus
				value={body}
				onChange={(event) => onChange(event.target.value)}
			/>
		</EditForm>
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
	const open = () => {
		action.reset();
		setDraft({ base: note, body: note?.body ?? "" });
	};
	const save = async () => {
		if (!draft) return;
		const { base, body } = draft;
		const { created_by: _, ...stored } = base ?? { created_by: "" };
		await client.call(
			"notes.save",
			base
				? noteEdit(stored as Parameters<typeof noteEdit>[0], {
						title: base.title,
						body,
					})
				: {
						kind: "note",
						title: `Notes: ${record.title}`.slice(0, 300),
						body,
						record_id: record.id,
					},
		);
		saved(draft);
	};
	return (
		<section className="pt-7">
			<Head title="My notes">
				{note && !draft && (
					<Action label="Edit my notes" autoFocus={edited} onClick={open}>
						<PencilIcon />
					</Action>
				)}
			</Head>
			<div className="pt-1">
				{draft ? (
					<TextForm
						label="My notes"
						body={draft.body}
						action={action}
						ready={draft.body.trim() !== ""}
						changed={draft.body !== (draft.base?.body ?? "")}
						onChange={(body) => setDraft({ ...draft, body })}
						onSave={save}
						onCancel={() => setDraft(undefined)}
					/>
				) : note ? (
					<Editable onEdit={open}>
						<SafeMarkdown text={note.body} />
					</Editable>
				) : (
					<button
						type="button"
						className="editable reading text-tertiary"
						// biome-ignore lint/a11y/noAutofocus: back where the form was opened.
						autoFocus={edited}
						onClick={open}
					>
						Write a note…
					</button>
				)}
			</div>
		</section>
	);
}

/** An AI summary, or another note on the meeting. */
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
	const [listed, setListed] = useState(false);
	// The same draft as on the note's own page.
	const [draft, setDraft, edited, saved] = useDraft<{
		base: Parameters<typeof noteEdit>[0];
		title: string;
		body: string;
	}>(note.id);
	const day = (time: string) => dayName(dayKey(new Date(time)), now);
	const name = note.kind === "summary" ? "summary" : "note";
	const open = () => {
		action.reset();
		const { created_by: _, ...base } = note;
		setDraft({ base, title: base.title, body: base.body });
	};
	const earlier = data?.note.history.filter(
		(old) => old.version < data.note.version,
	);
	return (
		<section className="pt-7">
			<Head
				title={note.kind === "summary" ? "AI summary" : "Note"}
				caption={`${writerName(note.written_by)} · ${day(note.updated_at)}`}
			>
				{!draft && (
					<Action label={`Edit ${name}`} autoFocus={edited} onClick={open}>
						<PencilIcon />
					</Action>
				)}
				{!draft && !!earlier?.length && (
					<Action
						label="Earlier versions"
						aria-expanded={listed}
						onClick={() => setListed(!listed)}
					>
						<ClockIcon />
					</Action>
				)}
			</Head>
			<div className="pt-1">
				{draft ? (
					<TextForm
						label={`The ${name}`}
						body={draft.body}
						action={action}
						ready={draft.title.trim() !== ""}
						changed={draft.body !== draft.base.body}
						onChange={(body) => setDraft({ ...draft, body })}
						onSave={async () => {
							await client.call("notes.save", noteEdit(draft.base, draft));
							saved(draft);
						}}
						onCancel={() => setDraft(undefined)}
					/>
				) : (
					<Editable onEdit={open}>
						<SafeMarkdown text={note.body} />
					</Editable>
				)}
			</div>
			{!draft && action.failed && (
				<p role="alert" className="pt-2 text-danger-text">
					{action.error}
				</p>
			)}
			{!draft && listed && data && (
				<ol aria-label="Earlier versions" className="pt-3">
					{[...(earlier ?? [])].reverse().map((old) => (
						<li key={old.version} className="pb-3">
							<p className="caption">
								{old.title} · {writerName(old.written_by)} ·{" "}
								{day(old.created_at)}
							</p>
							<p className="selectable whitespace-pre-wrap text-secondary">
								{old.body}
							</p>
							<button
								type="button"
								className="button mt-1"
								disabled={action.busy}
								onClick={() =>
									action.run(() =>
										client.call("notes.save", noteEdit(data.note, old)),
									)
								}
							>
								Restore this version
							</button>
						</li>
					))}
				</ol>
			)}
		</section>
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
				<MyNotes client={client} record={found.record} note={mine} />
				{others.map((note) => (
					<Summary key={note.id} client={client} note={note} now={now} />
				))}
				{found.memories.length > 0 && (
					<section className="pt-7">
						<Head title="Memories" />
						{/* Rows bring their own padding. */}
						<div className="-mx-3">
							<MemoryRows memories={found.memories} onOpen={onOpen} />
						</div>
					</section>
				)}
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
	return (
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
	);
}
