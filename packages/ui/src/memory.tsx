import type {
	Evidence,
	Memory,
	MemoryId,
	MemoryStatus,
	Note,
	Project,
} from "@scrubjay/core";
import { useCallback, useState } from "react";
import { type Client, useLoad } from "./client.ts";
import { EditForm, useDraft } from "./editor.tsx";
import { memoryEdit, unlessDeclined } from "./edits.ts";
import { dayKey, dayName, writerName } from "./format.ts";
import {
	MemoryFields,
	type MemoryText,
	textFrom,
	textOf,
} from "./memory-fields.tsx";
import { usePages } from "./pages.ts";
import { ListNotice, Menu, Notice, Page, Row } from "./parts.tsx";
import type { Route } from "./route.ts";
import { useAction } from "./use-action.ts";
import { VirtualList } from "./virtual-list.tsx";

export const STATUS: Record<MemoryStatus, string> = {
	active: "",
	proposed: "New",
	replaced: "Replaced",
	withdrawn: "Withdrawn",
};

const loadMemories = async (client: Client, cursor: string | undefined) => {
	const page = await client.call("memories.list", { cursor });
	return { items: page.memories, nextCursor: page.nextCursor };
};
/** With no kind asked for, main sends only the notes that stand alone. */
const loadNotes = async (client: Client, cursor: string | undefined) => {
	const page = await client.call("notes.list", { cursor });
	return { items: page.notes, nextCursor: page.nextCursor };
};

export const FILTERS = ["All", "Facts", "Notes"] as const;
export type Filter = (typeof FILTERS)[number];

type Item =
	| { topic: string }
	| { memory: Memory }
	| { note: Note }
	| { toggle: true };

/** No longer true: replaced by another fact, or taken back. */
const isOld = ({ status }: Memory) =>
	status === "replaced" || status === "withdrawn";

/** What waits for an answer, then facts under their project or person, then notes. */
function byTopic(
	memories: Memory[],
	notes: Note[],
	waiting: Memory[],
	projects: Project[],
) {
	const topics = new Map<string, Item[]>();
	const put = (topic: string, item: Item) => {
		const items = topics.get(topic) ?? [{ topic }];
		topics.set(topic, items);
		items.push(item);
	};
	const project = (id: string | null) =>
		projects.find((p) => p.id === id)?.name;
	for (const memory of waiting) put("Waiting for you", { memory });
	const asked = new Set(waiting.map((memory) => memory.id));
	for (const memory of memories)
		if (!asked.has(memory.id))
			put(project(memory.project_id) ?? memory.about ?? "General", { memory });
	for (const note of notes) put("Notes", { note });
	return [...topics.values()].flat();
}

/** When a memory is meant to be used; it changes what the sentence does. */
export function AppliesWhen({ text }: { text: string | null }) {
	return text === null ? null : (
		<p className="selectable text-secondary">Applies when: {text}</p>
	);
}

export function MemoryList({
	client,
	projects,
	waiting,
	onOpen,
	onAdd,
	filter,
}: {
	/** Which of the two are listed. */
	filter: Filter;
	client: Client;
	projects: Project[];
	/** Proposed memories, which stay on top until the owner answers. */
	waiting: Memory[];
	onOpen: (route: Route) => void;
	onAdd: (kind: "memory" | "note") => void;
}) {
	const memories = usePages(client, loadMemories);
	const notes = usePages(client, loadNotes);
	const shown = [
		...(filter === "Notes" ? [] : [memories]),
		...(filter === "Facts" ? [] : [notes]),
	];
	const failed = shown.some((pages) => pages.failed);
	const retry = () => {
		for (const pages of shown) if (pages.failed) pages.retry();
	};
	const loading = shown.some((pages) => !pages.items && !pages.failed);
	const [old, setOld] = useState(false);
	const facts = filter === "Notes" ? [] : (memories.items ?? []);
	const items = byTopic(
		old ? facts : facts.filter((memory) => !isOld(memory)),
		filter === "Facts" ? [] : (notes.items ?? []),
		filter === "Notes" ? [] : waiting,
		projects,
	);
	if (facts.some(isOld)) items.push({ toggle: true });
	const more = () => {
		for (const pages of shown) if (!pages.failed) pages.more();
	};
	return (
		<>
			{failed && (
				<ListNotice onRetry={retry}>Couldn't load everything here.</ListNotice>
			)}
			{loading ? (
				<ListNotice>Loading…</ListNotice>
			) : items.length === 0 && !failed ? (
				<ListNotice onAdd={() => onAdd(filter === "Notes" ? "note" : "memory")}>
					{filter === "Notes"
						? "No notes yet."
						: "Nothing remembered yet. What your AI learns about you appears here."}
				</ListNotice>
			) : (
				<VirtualList
					label="Memories and notes"
					items={items}
					itemKey={(item) =>
						"toggle" in item
							? "toggle"
							: "topic" in item
								? item.topic
								: "note" in item
									? item.note.id
									: item.memory.id
					}
					estimate={33}
					onEnd={more}
					render={(item) =>
						"toggle" in item ? (
							<button
								type="button"
								className="row text-secondary"
								onClick={() => setOld(!old)}
							>
								{old ? "Hide old facts" : "Show old facts"}
							</button>
						) : "topic" in item ? (
							<h2 className="label">{item.topic}</h2>
						) : "note" in item ? (
							<Row
								title={item.note.title}
								detail={item.note.kind === "daily" ? "Daily note" : "Note"}
								onClick={() => onOpen({ view: "note", id: item.note.id })}
							/>
						) : (
							<Row
								title={item.memory.statement}
								detail={STATUS[item.memory.status]}
								marked
								onClick={() => onOpen({ view: "memory", id: item.memory.id })}
							/>
						)
					}
				/>
			)}
		</>
	);
}

/** One memory: why it is believed, how it changed, and how to change it. */
export function MemoryPage({
	client,
	id,
	now,
	onOpen,
	onForgotten,
	projects,
}: {
	projects: Project[];
	client: Client;
	id: MemoryId;
	now: Date;
	onOpen: (route: Route) => void;
	onForgotten: () => void;
}) {
	const load = useCallback(
		(client: Client) => client.call("memories.get", { id }),
		[id],
	);
	const { data, failed, retry } = useLoad(client, load);
	const action = useAction();
	// The version the edit started from, so a newer one is never overwritten.
	const [draft, setDraft, edited, saved] = useDraft<
		MemoryText & { base: Memory }
	>(id);
	const day = (time: string) => dayName(dayKey(new Date(time)), now);

	if (!data)
		return (
			<Page>
				{failed ? (
					<Notice onRetry={retry}>Couldn't open this memory.</Notice>
				) : (
					<Notice>Loading…</Notice>
				)}
			</Page>
		);
	const { memory } = data;
	const ref = { id, version: memory.version };
	const act = (label: string, work: () => Promise<unknown>) => (
		<button
			type="button"
			className="button"
			disabled={action.busy}
			onClick={() => action.run(work)}
		>
			{label}
		</button>
	);
	const restore = (toVersion: number) => () =>
		client.call("memories.restore", { ...ref, toVersion });
	const current = memory.status === "proposed" || memory.status === "active";
	const forget = async () => {
		if (!(await unlessDeclined(client.call("memories.forget", ref)))) return;
		setDraft(undefined);
		onForgotten();
	};
	// A quote backs the wording of its own version, which may not be today's.
	const earlier = (version: number) => {
		const then = memory.history.find((old) => old.version === version);
		return then && then.statement !== memory.statement ? then.statement : null;
	};
	const proof = (evidence: Evidence) =>
		evidence.record_id === null ? (
			<p>
				Said in a chat with {writerName(evidence.reported_by)},{" "}
				{day(evidence.reported_at)}
			</p>
		) : (
			<>
				<blockquote className="selectable">“{evidence.quote}”</blockquote>
				<button
					type="button"
					className="text-accent-text underline"
					onClick={() => onOpen({ view: "record", id: evidence.record_id })}
				>
					Show where this was said
				</button>
			</>
		);

	return (
		<Page>
			{draft ? (
				<EditForm
					busy={action.busy}
					error={action.error}
					ready={draft.statement.trim() !== ""}
					changed={
						JSON.stringify(textOf(draft)) !==
						JSON.stringify(textOf(textFrom(draft.base)))
					}
					onSave={() =>
						action.run(async () => {
							await client.call("memories.save", memoryEdit(draft.base, draft));
							saved(draft);
						})
					}
					onCancel={() => setDraft(undefined)}
				>
					<MemoryFields
						value={draft}
						projects={projects}
						onChange={(text) => setDraft({ ...draft, ...text })}
					/>
				</EditForm>
			) : (
				<>
					<h1 className="statement selectable">{memory.statement}</h1>
					<p className="text-secondary capitalize">
						{[STATUS[memory.status], memory.kind].filter(Boolean).join(" · ")}
					</p>
					<AppliesWhen text={memory.applies_when} />
					<div className="flex gap-2 pt-3">
						{memory.status === "proposed" && (
							<button
								type="button"
								className="button button-primary"
								disabled={action.busy}
								onClick={() =>
									action.run(() =>
										unlessDeclined(client.call("memories.approve", ref)),
									)
								}
							>
								Keep
							</button>
						)}
						{memory.status === "active" && (
							<button
								type="button"
								className="button"
								// biome-ignore lint/a11y/noAutofocus: back where the form was opened.
								autoFocus={edited}
								onClick={() => setDraft({ base: memory, ...textFrom(memory) })}
							>
								Edit
							</button>
						)}
						<Menu
							label="More actions"
							disabled={action.busy}
							items={[
								...(current
									? [
											{
												label: "Withdraw",
												onSelect: () =>
													action.run(() =>
														client.call("memories.withdraw", ref),
													),
											},
										]
									: []),
								...(memory.version > 1
									? [
											{
												label: "Undo last change",
												onSelect: () => action.run(restore(memory.version - 1)),
											},
										]
									: []),
								{
									label: "Forget…",
									danger: true,
									onSelect: () => action.run(forget),
								},
							]}
						/>
					</div>
					{action.failed && (
						<p role="alert" className="pt-2 text-danger-text">
							{action.error}
						</p>
					)}
				</>
			)}
			<h2 className="label px-0">Evidence</h2>
			{memory.evidence.length === 0 && (
				<p className="text-tertiary">
					You wrote this yourself, or none was kept.
				</p>
			)}
			<ul>
				{memory.evidence.map((evidence) => (
					<li
						key={`${evidence.version} ${evidence.part_id} ${evidence.reported_at}`}
						className="pb-3"
					>
						{earlier(evidence.version) && (
							<p className="text-secondary">
								For an earlier wording: {earlier(evidence.version)}
							</p>
						)}
						{proof(evidence)}
					</li>
				))}
			</ul>
			<h2 className="label px-0">History</h2>
			<ol>
				{[...memory.history].reverse().map((old) => (
					<li key={old.version} className="flex items-baseline gap-3 py-1.5">
						<span className="min-w-0 flex-1">
							<span className="selectable">{old.statement}</span>
							<span className="block text-tertiary">
								{[
									STATUS[old.status],
									writerName(old.written_by),
									day(old.created_at),
									old.reason,
								]
									.filter(Boolean)
									.join(" · ")}
							</span>
						</span>
						{!draft &&
							old.version < memory.version &&
							act("Restore", restore(old.version))}
					</li>
				))}
			</ol>
		</Page>
	);
}
