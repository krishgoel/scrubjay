import type { RecordId, RecordPart } from "@scrubjay/core";
import { memo, useCallback, useState } from "react";
import { type Client, useLoad } from "./client.ts";
import { readDraft } from "./drafts.ts";
import { EditForm, useDraft } from "./editor.tsx";
import { recordEdit } from "./edits.ts";
import {
	dayKey,
	dayName,
	duration,
	SOURCE_NAMES,
	timeOfDay,
} from "./format.ts";
import { ExternalLink, SafeMarkdown } from "./markdown.tsx";
import { type Found, MeetingNotes, MemoryRows } from "./meeting.tsx";
import { ListNotice, Notice, Page } from "./parts.tsx";
import type { Route } from "./route.ts";
import { useAction } from "./use-action.ts";
import { VirtualList } from "./virtual-list.tsx";

const Part = memo(function Part({
	part,
	name,
	colour,
	layout,
}: {
	/** ChatGPT's own answers carry its layout tags. */
	layout: boolean;
	part: RecordPart;
	name: string;
	/** Set where the speaker changes, which is where the name is written. */
	colour: number | undefined;
}) {
	const time = part.at && timeOfDay(part.at);
	return (
		<div className={`group relative px-3 ${colour ? "pt-3 pb-1" : "py-1"}`}>
			{colour && (
				<p className="text-[12px] leading-[18px]">
					<span
						className="font-medium capitalize"
						style={{ color: `var(--speaker-${colour})` }}
					>
						{name}
					</span>
					<span className="pl-2 text-tertiary tabular-nums">{time}</span>
				</p>
			)}
			{/* Room at the right for the time, which shows on hover. */}
			<div className={colour ? "reading" : "reading pr-20"}>
				<SafeMarkdown text={part.text} layout={layout} />
			</div>
			{!colour && time && (
				<span className="absolute top-1.5 right-3 text-[12px] text-tertiary tabular-nums opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
					{time}
				</span>
			)}
		</div>
	);
});

/** How sources name a voice they could not tell, such as "Speaker 2". */
const GENERIC = /^speaker \d+$/i;

/** Who was there: real names, and only a count of the unnamed. */
export function people(participants: string[]) {
	const all = [...new Set(participants)];
	const names = all.filter((name) => !GENERIC.test(name));
	const others = all.length - names.length;
	if (others)
		names.push(
			`${others} ${names.length ? "other " : ""}speaker${others === 1 ? "" : "s"}`,
		);
	return names.join(", ");
}

/** A chat's two sides are the owner and the app. */
function called(speaker: string, record: Found["record"]) {
	if (record.kind === "meeting") return speaker;
	if (speaker === "user") return "You";
	return speaker === "assistant" ? SOURCE_NAMES[record.source] : speaker;
}

/** Only what ChatGPT itself wrote carries its layout tags. */
export const drawsTags = (source: string, speaker: string) =>
	source === "chatgpt" && speaker === "assistant";

/** Kept on this Mac, for every transcript. */
const SPEAKERS = "speakers";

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

const loadProjects = (client: Client) => client.call("projects.list", {});

/** The title and the project, edited together by clicking either. */
function Heading({
	client,
	record,
	details,
}: {
	client: Client;
	record: Found["record"];
	details: string;
}) {
	const projects = useLoad(client, loadProjects).data?.projects ?? [];
	const action = useAction();
	const [draft, setDraft, edited, saved] = useDraft<{
		base: Found["record"];
		title: string;
		project: string;
		field: "title" | "project";
	}>(`record:${record.id}`);
	const open = (field: "title" | "project") => {
		action.reset();
		setDraft({
			base: record,
			title: record.title,
			project: record.project_id ?? "",
			field,
		});
	};
	if (draft)
		return (
			<EditForm
				escapeCancels
				busy={action.busy}
				error={action.error}
				ready
				changed={
					draft.title !== draft.base.title ||
					draft.project !== (draft.base.project_id ?? "")
				}
				onSave={() =>
					action.run(async () => {
						await client.call("record.save", recordEdit(draft.base, draft));
						saved(draft);
					})
				}
				onCancel={() => setDraft(undefined)}
			>
				<input
					className="editing title"
					aria-label="Title"
					placeholder="Empty for the source's title"
					maxLength={500}
					// biome-ignore lint/a11y/noAutofocus: editing was just asked for.
					autoFocus={draft.field === "title"}
					value={draft.title}
					onChange={(event) =>
						setDraft({ ...draft, title: event.target.value })
					}
				/>
				<p className="caption -mt-1">{details}</p>
				<select
					className="field"
					aria-label="Project"
					// biome-ignore lint/a11y/noAutofocus: editing was just asked for.
					autoFocus={draft.field === "project"}
					value={draft.project}
					onChange={(event) =>
						setDraft({ ...draft, project: event.target.value })
					}
				>
					<option value="">No project</option>
					{/* Still chosen while the list is loading, or if it fails. */}
					{draft.project && !projects.some((p) => p.id === draft.project) && (
						<option value={draft.project}>Current project</option>
					)}
					{projects.map((project) => (
						<option key={project.id} value={project.id}>
							{project.name}
						</option>
					))}
				</select>
			</EditForm>
		);
	const project = projects.find((p) => p.id === record.project_id)?.name;
	return (
		<>
			<h1 className="title">
				<button
					type="button"
					className="editable"
					title="Edit title"
					// biome-ignore lint/a11y/noAutofocus: back where the form was opened.
					autoFocus={edited}
					onClick={() => open("title")}
				>
					{record.title || "Untitled"}
				</button>
			</h1>
			<p className="caption">
				{details} ·{" "}
				<button
					type="button"
					className="-mx-1 cursor-text rounded px-1 hover:bg-surface"
					title="Edit project"
					onClick={() => open("project")}
				>
					{project ?? "No project"}
				</button>
			</p>
		</>
	);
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
	const day = dayName(dayKey(new Date(data.record.started_at)), now);
	return (
		// Keyed, so another record starts with its own tab and drafts.
		<Opened
			key={data.record.id}
			client={client}
			found={data}
			day={day}
			now={now}
			onOpen={onOpen}
		/>
	);
}

function Opened({
	client,
	found,
	day,
	now,
	onOpen,
}: {
	client: Client;
	found: Found;
	day: string;
	now: Date;
	onOpen: (route: Route) => void;
}) {
	const { record, notes, memories } = found;
	const meeting = record.kind === "meeting";
	const [named, setNamed] = useState(
		() => localStorage.getItem(SPEAKERS) !== "hidden",
	);
	// Chosen once, so a note that arrives later doesn't move the reader.
	const [tab, setTab] = useState(() =>
		notes.length || memories.length || readDraft(`mine:${record.id}`)
			? "notes"
			: "transcript",
	);
	const shownTab = meeting ? tab : "transcript";
	const details = [
		SOURCE_NAMES[record.source],
		`${day}, ${timeOfDay(record.started_at)}`,
		duration(record),
		// A chat's two sides are named in it, and its app is named first.
		meeting && people(record.participants),
	]
		.filter(Boolean)
		.join(" · ");
	return (
		<div className="flex h-full min-h-0">
			<div className="flex min-w-0 flex-1 flex-col">
				{/* The same box as the transcript, so their left edges line up. */}
				<header className="page-gutter shrink-0 overflow-hidden pt-2 pb-1">
					<div className="column flex flex-col gap-1 px-3">
						<Heading client={client} record={record} details={details} />
						{record.url && (
							<p>
								<ExternalLink href={record.url}>Open original</ExternalLink>
							</p>
						)}
						{meeting && (
							<div className="flex items-center gap-4 pt-2">
								<div
									role="tablist"
									className="flex gap-4"
									onKeyDown={(event) => {
										if (!/^Arrow(Left|Right)$/.test(event.key)) return;
										event.preventDefault();
										const next = tab === "notes" ? "transcript" : "notes";
										setTab(next);
										document.getElementById(`tab-${next}`)?.focus();
									}}
								>
									{(["notes", "transcript"] as const).map((name) => (
										<button
											key={name}
											type="button"
											role="tab"
											id={`tab-${name}`}
											className="tab capitalize"
											aria-selected={tab === name}
											aria-controls="meeting-panel"
											tabIndex={tab === name ? 0 : -1}
											onClick={() => setTab(name)}
										>
											{name}
										</button>
									))}
								</div>
								{shownTab === "transcript" && record.parts.length > 0 && (
									<label className="caption ml-auto flex items-center gap-1.5">
										<input
											type="checkbox"
											role="switch"
											checked={named}
											aria-checked={named}
											onChange={(event) => {
												const next = event.target.checked;
												localStorage.setItem(
													SPEAKERS,
													next ? "shown" : "hidden",
												);
												setNamed(next);
											}}
										/>
										Speakers
									</label>
								)}
							</div>
						)}
					</div>
				</header>
				<div
					id="meeting-panel"
					className="flex min-h-0 flex-1 flex-col"
					{...(meeting
						? { role: "tabpanel", "aria-labelledby": `tab-${shownTab}` }
						: {})}
				>
					{shownTab === "notes" ? (
						<MeetingNotes
							client={client}
							found={found}
							now={now}
							onOpen={onOpen}
						/>
					) : record.parts.length === 0 ? (
						<ListNotice>Nothing was captured in this one.</ListNotice>
					) : (
						<VirtualList
							label="Transcript"
							items={labelled(record.parts)}
							itemKey={({ part }) => part.part_id}
							estimate={60}
							render={({ part, colour }) => (
								<Part
									part={part}
									name={called(part.speaker, record)}
									layout={drawsTags(record.source, part.speaker)}
									// A chat's two sides are always told apart.
									colour={named || !meeting ? colour : undefined}
								/>
							)}
						/>
					)}
				</div>
			</div>
			{!meeting && (notes.length > 0 || memories.length > 0) && (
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
					<MemoryRows memories={memories} onOpen={onOpen} />
				</aside>
			)}
		</div>
	);
}
