import { useCallback, useEffect, useRef, useState } from "react";
import { NewMemory, NewNote, type NoteText } from "./add.tsx";
import { ApprovalSheet, type ConnectRequest } from "./approval.tsx";
import { type Client, useLoad } from "./client.ts";
import { ConnectedAI } from "./connected.tsx";
import { useDraft } from "./editor.tsx";
import {
	BackIcon,
	ChatIcon,
	ConnectedIcon,
	MeetingsIcon,
	MemoryIcon,
	NotesIcon,
	ProjectIcon,
	SearchIcon,
	SettingsIcon,
	SourcesIcon,
	TodayIcon,
} from "./icons.tsx";
import { useImport } from "./import.tsx";
import { MemoryList, MemoryPage } from "./memory.tsx";
import { BLANK, type MemoryText } from "./memory-fields.tsx";
import { NoteList, NotePage } from "./notes.tsx";
import { arrowKeys, Notice } from "./parts.tsx";
import { Reader } from "./reader.tsx";
import type { Route } from "./route.ts";
import { SearchResults } from "./search.tsx";
import { Settings } from "./settings.tsx";
import { Sources } from "./sources.tsx";
import { Timeline } from "./timeline.tsx";

/** The places with a list of their own. Anything else opens over one. */
const SECTIONS = [
	"today",
	"meetings",
	"conversations",
	"project",
	"notes",
	"memory",
	"sources",
	"connected",
	"settings",
];
// A memory with an id is one memory's page, not the Memory section.
const isPage = (route: Route) =>
	!SECTIONS.includes(route.view) || (route.view === "memory" && "id" in route);

const TITLES: Partial<Record<Route["view"], string>> = {
	today: "Today",
	meetings: "Meetings",
	conversations: "Conversations",
	notes: "Notes",
	memory: "Memory",
	sources: "Sources",
	connected: "Connected AI",
	settings: "Settings",
};

const loadProjects = (client: Client) => client.call("projects.list", {});
const loadProposed = (client: Client) =>
	client.call("memories.list", { status: "proposed" });

/** The full window. The caller holds the route, so the menu can open it anywhere. */
export function AppWindow({
	client,
	route,
	onRoute,
	now = new Date(),
}: {
	client: Client;
	route: Route;
	onRoute: (route: Route) => void;
	now?: Date;
}) {
	const [query, setQuery] = useState("");
	const importing = useImport(client);
	const newMemory = useDraft<MemoryText>("new memory");
	const newNote = useDraft<NoteText>("new note");
	const add = useRef<HTMLButtonElement>(null);
	const [list, setList] = useState<Route>(
		isPage(route) ? { view: "today" } : route,
	);
	if (!isPage(route) && route !== list) setList(route);

	// A place opened from outside, such as the menu, must not hide behind a search.
	const [shown, setShown] = useState(route);
	// The title bar draws its line only once what is under it has scrolled. A
	// list keeps its place while a page is over it, and starts afresh otherwise.
	const section = "id" in list ? `${list.view} ${list.id}` : list.view;
	const [scrolled, setScrolled] = useState({
		section,
		list: false,
		page: false,
	});
	if (scrolled.section !== section)
		setScrolled({ section, list: false, page: false });
	if (route !== shown) {
		setShown(route);
		setQuery("");
		setScrolled((now) => ({ ...now, page: false }));
	}
	const onScroll = (layer: "list" | "page") => (event: React.UIEvent) => {
		const box = event.target as HTMLElement;
		if (box.classList.contains("page-gutter"))
			setScrolled((now) => ({ ...now, [layer]: box.scrollTop > 0 }));
	};

	const projects = useLoad(client, loadProjects);
	const proposed = useLoad(client, loadProposed).data;
	const project =
		list.view === "project"
			? projects.data?.projects.find((p) => p.id === list.id)
			: undefined;

	// The sheet keeps the request it opened with: a newer one must not take its
	// place under the pointer.
	const [requests, setRequests] = useState<ConnectRequest[]>([]);
	const asking = requests[0];
	/** Puts a request on the sheet, or behind the one already there. */
	const ask = useCallback(
		(request: ConnectRequest) =>
			setRequests((queue) =>
				queue.some((r) => r.requestId === request.requestId)
					? queue
					: [...queue, request],
			),
		[],
	);
	useEffect(() => client.on("connect.requested", ask), [client, ask]);

	const search = useRef<HTMLInputElement>(null);
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.metaKey && event.key === "k") {
				event.preventDefault();
				search.current?.focus();
				search.current?.select();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);

	// Going back returns focus to the row that was opened.
	const opener = useRef<HTMLElement>(null);
	const open = (next: Route) => {
		// Jumping between pages keeps the row in the list as the way back.
		if (isPage(next) && !isPage(route))
			opener.current = document.activeElement as HTMLElement;
		setQuery("");
		onRoute(next);
	};
	const covered = isPage(route) || query.trim() !== "";
	// A page takes focus itself, so keys work in it and nothing wears a ring.
	const page = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (isPage(route)) page.current?.focus();
	}, [route]);
	/** Where the window is by the time something slow finishes. */
	const latest = useRef(route);
	latest.current = route;
	useEffect(() => {
		const to = opener.current;
		if (covered || !to) return;
		opener.current = null;
		// A search result is gone by now, so its place is the search box.
		(to.isConnected ? to : search.current)?.focus();
	}, [covered]);

	const title = project?.name ?? TITLES[list.view];
	const startMemory = () => newMemory[1](newMemory[0] ?? BLANK);
	const startNote = () => newNote[1](newNote[0] ?? { title: "", body: "" });
	/** What was just made opens, unless they have gone elsewhere. */
	const made = (section: Route["view"], next: Route) => {
		if (latest.current.view !== section) return;
		// Back returns to Add: the form, and what had focus in it, are gone.
		opener.current = add.current;
		onRoute(next);
	};
	const nav = (
		to: Route,
		Icon: () => React.ReactNode,
		label: string,
		badge?: string,
	) => (
		<button
			key={label}
			type="button"
			className="row nav-row aria-[current=page]:bg-surface-strong"
			aria-current={
				to.view === list.view &&
				("id" in to ? "id" in list && to.id === list.id : true)
					? "page"
					: undefined
			}
			onClick={() => open(to)}
		>
			<span className="text-secondary">
				<Icon />
			</span>
			<span className="min-w-0 flex-1 truncate">{label}</span>
			{badge && (
				<span className="caption tabular-nums">
					{badge}
					<span className="sr-only"> new</span>
				</span>
			)}
		</button>
	);

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: Escape leaves search or a page.
		<div
			className="flex h-screen"
			onKeyDown={(event) => {
				// The sheet closes itself; the same key must not also leave the page.
				if (event.key !== "Escape" || asking) return;
				// An open menu takes it, and closes itself.
				if (document.querySelector(":popover-open")) return;
				if (query) {
					setQuery("");
					// The focused result is about to go.
					search.current?.focus();
				} else if (isPage(route)) onRoute(list);
			}}
		>
			<div className="flex w-52 shrink-0 flex-col border-line border-r">
				{/* Room for the window's traffic lights. */}
				<div className="drag h-[52px] shrink-0" />
				<nav
					aria-label="Sections"
					className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-2"
					onKeyDown={arrowKeys}
				>
					{nav({ view: "today" }, TodayIcon, "Today")}
					{nav({ view: "meetings" }, MeetingsIcon, "Meetings")}
					{nav({ view: "conversations" }, ChatIcon, "Conversations")}
					{nav({ view: "notes" }, NotesIcon, "Notes")}
					{nav(
						{ view: "memory" },
						MemoryIcon,
						"Memory",
						proposed?.memories.length
							? `${proposed.memories.length}${proposed.nextCursor ? "+" : ""}`
							: undefined,
					)}
					<h2 className="label px-2">Projects</h2>
					{projects.failed && (
						<Notice onRetry={projects.retry}>Couldn't load projects.</Notice>
					)}
					{projects.data?.projects.length === 0 && (
						<p className="px-2 text-secondary">None yet.</p>
					)}
					{projects.data?.projects.map((p) =>
						nav({ view: "project", id: p.id }, ProjectIcon, p.name),
					)}
					<div className="mt-auto flex flex-col gap-0.5 pt-4">
						{nav({ view: "sources" }, SourcesIcon, "Sources")}
						{nav({ view: "connected" }, ConnectedIcon, "Connected AI")}
						{nav({ view: "settings" }, SettingsIcon, "Settings")}
					</div>
				</nav>
			</div>
			<main className="@container flex min-w-0 flex-1 flex-col">
				<header
					className={`drag flex h-[52px] shrink-0 items-center gap-2 border-b pr-3 pl-6 ${scrolled[covered ? "page" : "list"] ? "border-line" : "border-transparent"}`}
				>
					{isPage(route) && !query.trim() && (
						<button
							type="button"
							className="button button-ghost -ml-1 pl-1.5"
							onClick={() => onRoute(list)}
						>
							<BackIcon />
							{title}
						</button>
					)}
					<div className="flex-1" />
					<div className="relative w-60 focus-within:w-80">
						<span className="pointer-events-none absolute top-1.5 left-2 text-secondary">
							<SearchIcon />
						</span>
						<input
							ref={search}
							type="search"
							className="field peer block w-full pl-7!"
							placeholder="Search or ask…"
							aria-label="Search or ask"
							aria-keyshortcuts="Meta+K"
							maxLength={200}
							value={query}
							onChange={(event) => setQuery(event.target.value)}
						/>
						{!query && (
							<kbd className="caption pointer-events-none absolute top-1.5 right-2 font-sans text-tertiary peer-focus:hidden">
								⌘K
							</kbd>
						)}
					</div>
				</header>
				<div className="relative min-h-0 flex-1">
					{/*
					 * The list stays mounted, so it keeps its scroll position. It is hidden
					 * rather than painted over, as the window has no background of its own.
					 */}
					<div
						className={`flex h-full flex-col ${covered ? "invisible" : ""}`}
						inert={covered}
						onScrollCapture={onScroll("list")}
					>
						<div className="page-gutter shrink-0 overflow-hidden pt-2">
							<div className="column flex items-center gap-3 px-3">
								<h1 className="title min-w-0 flex-1">{title}</h1>
								{(list.view === "memory" || list.view === "notes") && (
									<button
										ref={add}
										type="button"
										className="button"
										onClick={list.view === "memory" ? startMemory : startNote}
									>
										Add
									</button>
								)}
							</div>
						</div>
						{list.view === "sources" ||
						list.view === "connected" ||
						list.view === "settings" ? (
							<div className="page-gutter min-h-0 flex-1 overflow-y-auto pt-4 pb-8">
								<div className="column px-3">
									{list.view === "sources" ? (
										<Sources client={client} now={now} importing={importing} />
									) : list.view === "connected" ? (
										<ConnectedAI client={client} now={now} onReview={ask} />
									) : (
										<Settings client={client} />
									)}
								</div>
							</div>
						) : list.view === "notes" && newNote[0] ? (
							<NewNote
								client={client}
								draft={newNote}
								onClose={() => add.current?.focus()}
								onMade={(id) => made("notes", { view: "note", id })}
							/>
						) : list.view === "memory" && newMemory[0] ? (
							<NewMemory
								client={client}
								projects={projects.data?.projects ?? []}
								draft={newMemory}
								onClose={() => add.current?.focus()}
								onMade={(id) => made("memory", { view: "memory", id })}
							/>
						) : list.view === "notes" ? (
							<NoteList client={client} onOpen={open} />
						) : list.view === "memory" ? (
							<MemoryList
								client={client}
								projects={projects.data?.projects ?? []}
								onOpen={open}
								onAdd={startMemory}
							/>
						) : (
							<Timeline
								client={client}
								filter={{
									kind:
										list.view === "meetings"
											? "meeting"
											: list.view === "conversations"
												? "conversation"
												: undefined,
									project: list.view === "project" ? list.id : undefined,
								}}
								daily={list.view === "today"}
								now={now}
								onOpen={open}
							/>
						)}
					</div>
					{covered && (
						<div
							ref={page}
							tabIndex={-1}
							className="absolute inset-0 flex flex-col outline-none!"
							onScrollCapture={onScroll("page")}
						>
							{query.trim() ? (
								// biome-ignore lint/a11y/noStaticElementInteractions: arrow keys between results.
								<div
									className="page-gutter h-full overflow-y-auto py-3"
									onKeyDown={arrowKeys}
								>
									<div className="column">
										<SearchResults
											client={client}
											query={query.trim()}
											onOpen={open}
										/>
									</div>
								</div>
							) : route.view === "record" ? (
								<Reader
									key={route.id}
									client={client}
									id={route.id}
									now={now}
									onOpen={open}
								/>
							) : route.view === "note" ? (
								<NotePage
									key={route.id}
									client={client}
									id={route.id}
									now={now}
								/>
							) : route.view === "memory" && "id" in route ? (
								<MemoryPage
									key={route.id}
									client={client}
									id={route.id}
									now={now}
									onOpen={open}
									projects={projects.data?.projects ?? []}
									onForgotten={() => {
										const now = latest.current;
										// Forgetting is slow to confirm, and they may have moved on.
										if (!("id" in now && now.id === route.id)) return;
										// Its row is about to go, so it can't take focus back.
										opener.current = search.current;
										// Not a place opened from outside: a search stays.
										setShown(list);
										onRoute(list);
									}}
								/>
							) : null}
						</div>
					)}
				</div>
			</main>
			{asking && (
				<ApprovalSheet
					key={asking.requestId}
					client={client}
					request={asking}
					another={requests.length > 1}
					onClose={() => setRequests((queue) => queue.slice(1))}
				/>
			)}
		</div>
	);
}
