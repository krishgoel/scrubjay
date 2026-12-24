import type { Note, StoredRecord } from "@scrubjay/core";
import { useCallback, useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { type Client, useLoad } from "./client.ts";
import { ago, dayKey, duration, SOURCE_NAMES } from "./format.ts";
import { SettingsIcon } from "./icons.tsx";
import { arrowKeys, Notice, Row } from "./parts.tsx";
import type { Route } from "./route.ts";
import { SearchResults } from "./search.tsx";

interface Props {
	client: Client;
	/** Show this place in the full window. */
	onOpen: (route: Route) => void;
	now?: Date;
}

/** What the menu bar icon opens. */
export function Dropdown({ client, onOpen, now = new Date() }: Props) {
	const [query, setQuery] = useState("");
	const text = query.trim();
	// On the window, so it works after a click on empty space takes focus away.
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			// An input method uses Escape to drop what it is composing.
			if (event.key !== "Escape" || event.isComposing) return;
			// Emptied before closing, which cancels a running answer.
			flushSync(() => setQuery(""));
			window.close();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: arrow keys between the buttons inside.
		<div
			// Its content sets the height, so the window holding it can follow.
			className="flex max-h-[520px] w-[360px] flex-col"
			onKeyDown={arrowKeys}
		>
			<div className="p-3 pb-1">
				<input
					type="search"
					className="field w-full"
					placeholder="Search or ask…"
					aria-label="Search or ask"
					maxLength={200}
					// biome-ignore lint/a11y/noAutofocus: the menu opens to be typed into.
					autoFocus
					value={query}
					onChange={(event) => setQuery(event.target.value)}
				/>
			</div>
			<div className="min-h-0 overflow-y-auto px-2 pb-2">
				{text ? (
					<SearchResults client={client} query={text} onOpen={onOpen} />
				) : (
					<Today client={client} onOpen={onOpen} now={now} />
				)}
			</div>
			<footer className="border-line border-t p-2">
				<SyncLine client={client} now={now} />
				<NewMemories client={client} onOpen={onOpen} />
				<div className="flex items-center gap-2 pt-1">
					<button
						type="button"
						className="button flex-1"
						onClick={() => onOpen({ view: "today" })}
					>
						Open Scrubjay
					</button>
					<button
						type="button"
						className="button button-ghost icon-button"
						aria-label="Settings"
						title="Settings"
						onClick={() => onOpen({ view: "settings" })}
					>
						<SettingsIcon />
					</button>
				</div>
			</footer>
		</div>
	);
}

/** Both lists are newest first, so pages are read until they reach past today. */
export async function loadToday(client: Client, today: string) {
	const records: StoredRecord[] = [];
	let cursor: string | undefined;
	do {
		const page = await client.call("timeline.list", { cursor });
		records.push(...page.records);
		const last = page.records.at(-1);
		const more = last && dayKey(new Date(last.started_at)) >= today;
		cursor = (more && page.nextCursor) || undefined;
	} while (cursor);
	let note: Note | undefined;
	do {
		const page = await client.call("notes.list", { kind: "daily", cursor });
		note = page.notes.find((note) => note.day === today);
		const past = page.notes.some((note) => note.day && note.day < today);
		cursor = (!note && !past && page.nextCursor) || undefined;
	} while (cursor);
	return { records, note };
}

function Today({ client, onOpen, now }: Required<Props>) {
	const today = dayKey(now);
	const load = useCallback(
		(client: Client) => loadToday(client, today),
		[today],
	);
	const { data, failed, retry } = useLoad(client, load);
	const note = data?.note;
	// The routine's own chats are bookkeeping, not part of the user's day.
	const records = data?.records.filter(
		(record) =>
			record.origin !== "routine" &&
			dayKey(new Date(record.started_at)) === today,
	);
	return (
		<section aria-labelledby="today">
			<h2 id="today" className="label px-3">
				Today
			</h2>
			{failed && <Notice onRetry={retry}>Couldn't load today.</Notice>}
			{!failed && !records && <Notice>Loading today…</Notice>}
			{records && records.length === 0 && !note && (
				<Notice>
					Nothing yet today. Meetings and chats appear here as they sync.
				</Notice>
			)}
			{note && (
				<Row
					title={note.title}
					detail="Daily note"
					onClick={() => onOpen({ view: "note", id: note.id })}
				/>
			)}
			{records?.map((record) => (
				<Row
					key={record.id}
					title={record.title}
					detail={[SOURCE_NAMES[record.source], duration(record)]
						.filter(Boolean)
						.join(" · ")}
					onClick={() => onOpen({ view: "record", id: record.id })}
				/>
			))}
		</section>
	);
}

const loadSources = (client: Client) => client.call("sources.list", {});

function SyncLine({ client, now }: { client: Client; now: Date }) {
	const { data, failed } = useLoad(client, loadSources);
	const [syncing, setSyncing] = useState<ReadonlySet<string>>(new Set());
	useEffect(
		() =>
			client.on("sync.progress", ({ kind, done }) =>
				setSyncing((old) => {
					const next = new Set(old);
					if (done) next.delete(kind);
					else next.add(kind);
					return next;
				}),
			),
		[client],
	);

	const active = data?.sources.filter((source) => !source.paused) ?? [];
	const broken = active.filter((source) => source.lastError !== null);
	const last = active
		.flatMap((source) => source.lastSyncedAt ?? [])
		.sort((a, b) => Date.parse(a) - Date.parse(b))
		.at(-1);
	let line = "Not synced yet";
	if (failed) line = "Sync status unavailable";
	else if (!data) line = "Checking sync…";
	else if (syncing.size) line = "Syncing…";
	else if (broken[0])
		line =
			broken.length === 1
				? `${SOURCE_NAMES[broken[0].kind]} needs attention`
				: `${broken.length} sources need attention`;
	else if (last) line = `Everything synced · ${ago(last, now)}`;
	return (
		<p role="status" className="px-3 py-1 text-secondary">
			{line}
		</p>
	);
}

const loadProposed = (client: Client) =>
	client.call("memories.list", { status: "proposed" });

/** Proposed memories are the ones waiting for the user to look. */
function NewMemories({ client, onOpen }: Pick<Props, "client" | "onOpen">) {
	const { data } = useLoad(client, loadProposed);
	const count = data?.memories.length;
	if (!count) return null;
	return (
		<Row
			title={`${count}${data.nextCursor ? "+" : ""} new ${count === 1 ? "memory" : "memories"}`}
			detail="›"
			onClick={() => onOpen({ view: "memory" })}
		/>
	);
}
