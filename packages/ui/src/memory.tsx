import type {
	Evidence,
	Memory,
	MemoryId,
	MemoryStatus,
	Project,
} from "@scrubjay/core";
import { useCallback } from "react";
import { type Client, useLoad } from "./client.ts";
import { EditForm, useDraft } from "./editor.tsx";
import { memoryEdit, unlessDeclined } from "./edits.ts";
import { dayKey, dayName, writerName } from "./format.ts";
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

type Item = { topic: string } | { memory: Memory };

/** Sentences under the project or person they concern. */
function byTopic(memories: Memory[], projects: Project[]) {
	const topics = new Map<string, Item[]>();
	for (const memory of memories) {
		const topic =
			projects.find((p) => p.id === memory.project_id)?.name ??
			memory.about ??
			"General";
		const items = topics.get(topic) ?? [{ topic }];
		topics.set(topic, items);
		items.push({ memory });
	}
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
	onOpen,
}: {
	client: Client;
	projects: Project[];
	onOpen: (route: Route) => void;
}) {
	const pages = usePages(client, loadMemories);
	if (pages.failed && !pages.items?.length)
		return (
			<ListNotice onRetry={pages.retry}>Couldn't load memories.</ListNotice>
		);
	if (!pages.items) return <ListNotice>Loading…</ListNotice>;
	if (pages.items.length === 0)
		return (
			<ListNotice>
				Nothing remembered yet. What your AI learns about you appears here.
			</ListNotice>
		);
	return (
		<>
			{pages.failed && (
				<ListNotice onRetry={pages.retry}>Couldn't load more.</ListNotice>
			)}
			<VirtualList
				label="Memories"
				items={byTopic(pages.items, projects)}
				itemKey={(item) => ("topic" in item ? item.topic : item.memory.id)}
				estimate={33}
				onEnd={pages.failed ? undefined : pages.more}
				render={(item) =>
					"topic" in item ? (
						<h2 className="label">{item.topic}</h2>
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
}: {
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
	const [draft, setDraft, edited, saved] = useDraft<{
		base: Memory;
		statement: string;
	}>(id);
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
					changed={draft.statement !== draft.base.statement}
					onSave={() =>
						action.run(async () => {
							await client.call(
								"memories.save",
								memoryEdit(draft.base, draft.statement),
							);
							saved(draft);
						})
					}
					onCancel={() => setDraft(undefined)}
				>
					<textarea
						className="field h-auto! py-2"
						aria-label="Memory"
						rows={3}
						maxLength={300}
						// biome-ignore lint/a11y/noAutofocus: Edit was just pressed.
						autoFocus
						value={draft.statement}
						onChange={(event) =>
							setDraft({ ...draft, statement: event.target.value })
						}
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
								onClick={() =>
									setDraft({ base: memory, statement: memory.statement })
								}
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
