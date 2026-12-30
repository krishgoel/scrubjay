import type { DesktopOutput } from "@scrubjay/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { show } from "./activity.tsx";
import { type Client, useLoad } from "./client.ts";
import { dayKey, dayName, SOURCE_NAMES } from "./format.ts";
import {
	ChatIcon,
	MeetingsIcon,
	MemoryIcon,
	NoteIcon,
	SearchIcon,
} from "./icons.tsx";
import { Notice } from "./parts.tsx";
import type { Route } from "./route.ts";

type SearchResult = DesktopOutput<"search.query">["results"][number];

const routeTo = (result: SearchResult): Route =>
	({
		view:
			result.type === "memory" || result.type === "note"
				? result.type
				: "record",
		id: result.id,
	}) as Route;

/** `value`, once it has stopped changing. Absent until it first does. */
function useSettled(value: string, ms: number) {
	const [settled, setSettled] = useState<string>();
	useEffect(() => {
		const timer = setTimeout(() => setSettled(value), ms);
		return () => clearTimeout(timer);
	}, [value, ms]);
	return settled;
}

/** Matches for `query`, once it has stopped changing: one search a pause. */
function useSearch(client: Client, query: string) {
	const settled = useSettled(query, 150);
	const load = useCallback(
		(client: Client) =>
			settled
				? client.call("search.query", {
						query: settled,
						in: ["memory", "notes", "meetings", "conversations"],
						limit: 20,
					})
				: new Promise<never>(() => {}),
		[settled],
	);
	// An answer to an earlier query is dropped, however late it comes.
	return { settled, ...useLoad(client, load) };
}

const KINDS = {
	memory: { group: "Memory", Icon: MemoryIcon },
	note: { group: "Memory", Icon: NoteIcon },
	meeting: { group: "Meetings", Icon: MeetingsIcon },
	conversation: { group: "AI chats", Icon: ChatIcon },
};
const GROUPS = ["Memory", "Meetings", "AI chats"];

/** Results under their kind, keeping the search's order inside each. */
export const byKind = (results: SearchResult[]) =>
	[...results].sort(
		(a, b) =>
			GROUPS.indexOf(KINDS[a.type].group) - GROUPS.indexOf(KINDS[b.type].group),
	);

/** `text` with the typed words marked. */
export function tint(text: string, query: string) {
	const words = query
		.split(/\s+/)
		.filter(Boolean)
		.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
	if (!words.length) return text;
	return text.split(new RegExp(`(${words.join("|")})`, "gi")).map((part, i) =>
		// Splitting on a captured pattern puts the matches at the odd places.
		i % 2 ? (
			// biome-ignore lint/suspicious/noArrayIndexKey: the text never reorders.
			<mark key={i} className="bg-transparent text-accent-text">
				{part}
			</mark>
		) : (
			part
		),
	);
}

/** The last few things that happened, each once. */
const loadRecent = async (client: Client) => {
	const { entries } = await client.call("activity.list", {});
	const items = entries.map((entry) => ({ ...show(entry, undefined), entry }));
	// The newest mention of each place: a meeting and its note lead to one.
	const seen = new Set<string>();
	return items
		.filter((item) => {
			const key = JSON.stringify(item.to);
			return !seen.has(key) && seen.add(key);
		})
		.slice(0, 6);
};

interface Hit {
	key: string;
	group: string;
	Icon: () => React.ReactNode;
	title: string;
	detail: string;
	day: string;
	to: Route;
}

/** A search box that floats over the window. It works only while this is in front. */
export function SearchBar({
	client,
	now,
	onOpen,
	onClose,
}: {
	client: Client;
	now: Date;
	onOpen: (route: Route) => void;
	onClose: () => void;
}) {
	const dialog = useRef<HTMLDialogElement>(null);
	useEffect(() => dialog.current?.showModal(), []);
	const [query, setQuery] = useState("");
	const text = query.trim();
	const { settled, data, failed, retry } = useSearch(client, text);
	const recent = useLoad(client, loadRecent);

	// A bare date is already a day; read as a time, it can land on the one before.
	const on = (time: string) =>
		dayName(time.length === 10 ? time : dayKey(new Date(time)), now);
	const hits: Hit[] = text
		? byKind(data?.results ?? []).map((result) => ({
				key: result.id,
				...KINDS[result.type],
				title: result.title || result.passage,
				detail: result.title ? result.passage : "",
				day: on(result.date),
				to: routeTo(result),
			}))
		: (recent.data ?? []).map(({ Icon, title, label, to, entry }) => ({
				key: JSON.stringify(to),
				group: "Recent",
				Icon,
				title,
				detail: entry.type === "record" ? SOURCE_NAMES[entry.source] : label,
				day: on(entry.at),
				to,
			}));

	// The highlight goes back to the top whenever the list changes.
	const listed = hits.map((hit) => hit.key).join();
	const [picked, setPicked] = useState({ of: "", at: 0 });
	const at = picked.of === listed ? picked.at : 0;
	const pick = (index: number) => {
		setPicked({ of: listed, at: index });
		document.getElementById(`hit-${index}`)?.scrollIntoView({
			block: "nearest",
		});
	};
	const open = (hit: Hit) => {
		// Not while the list is still an older query's.
		if (text && settled !== text) return;
		// Closed first, so focus is back where it was before the place opens.
		dialog.current?.close();
		onOpen(hit.to);
	};

	let note = "";
	if (text && failed) note = "Search didn't work.";
	else if (text && !data) note = "Searching…";
	else if (!text && recent.failed) note = "Couldn't load recent things.";
	else if (!hits.length && (text || recent.data))
		note = text ? "Nothing matches." : "Nothing here yet.";

	return (
		// biome-ignore lint/a11y/useKeyWithClickEvents: Escape is the dialog's own.
		<dialog
			ref={dialog}
			aria-label="Search"
			className="search-bar panel"
			onClose={onClose}
			onCancel={(event) => {
				// Escape closes now. Chromium reports close on a later frame.
				event.preventDefault();
				event.currentTarget.close();
				onClose();
			}}
			onClick={(event) => {
				// A click beside the box lands on the dialog itself.
				if (event.target === dialog.current) dialog.current?.close();
			}}
		>
			<div className="flex max-h-[76vh] flex-col">
				<label className="flex items-center gap-3 px-4.5 py-3.5 text-secondary">
					<SearchIcon />
					<input
						type="text"
						role="combobox"
						aria-label="Search"
						aria-expanded="true"
						aria-controls="found"
						aria-activedescendant={hits.length ? `hit-${at}` : undefined}
						placeholder="Search"
						maxLength={200}
						autoFocus
						className="min-w-0 flex-1 bg-transparent text-[18px] text-foreground outline-none!"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						onKeyDown={(event) => {
							if (event.nativeEvent.isComposing) return;
							const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
							if (step) {
								event.preventDefault();
								pick(Math.max(0, Math.min(hits.length - 1, at + step)));
							} else if (event.key === "Enter") {
								event.preventDefault();
								const hit = hits[at];
								if (hit) open(hit);
							}
						}}
					/>
				</label>
				<div
					id="found"
					role="listbox"
					aria-label="Results"
					className="min-h-0 overflow-y-auto px-2 pb-2"
				>
					{note && (
						<Notice
							onRetry={
								text
									? failed
										? retry
										: undefined
									: recent.failed
										? recent.retry
										: undefined
							}
						>
							{note}
						</Notice>
					)}
					{hits.map((hit, index) => (
						<div key={hit.key} role="presentation">
							{hit.group !== hits[index - 1]?.group && (
								<p role="presentation" className="label pt-2!">
									{hit.group}
								</p>
							)}
							<button
								type="button"
								role="option"
								id={`hit-${index}`}
								aria-selected={index === at}
								tabIndex={-1}
								className="row items-center! aria-selected:bg-surface-strong"
								onMouseMove={() => index !== at && pick(index)}
								onClick={() => open(hit)}
							>
								<span className="shrink-0 text-secondary">
									<hit.Icon />
								</span>
								<span className="min-w-0 flex-1">
									<span className="block truncate">
										{tint(hit.title || "Untitled", text)}
									</span>
									<span className="block truncate text-[12px] text-secondary">
										{tint(hit.detail, text)}
									</span>
								</span>
								<span className="caption shrink-0">{hit.day}</span>
							</button>
						</div>
					))}
				</div>
				<p className="caption flex gap-4 border-line border-t px-4.5 py-2">
					<span>↩ Open</span>
					<span>↑↓ Move</span>
					<span>esc Close</span>
				</p>
			</div>
		</dialog>
	);
}
