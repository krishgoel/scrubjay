import { useCallback, useEffect, useRef, useState } from "react";
import { Activity } from "./activity.tsx";
import { NewMemory, NewNote, type NoteText } from "./add.tsx";
import { ApprovalSheet, type ConnectRequest } from "./approval.tsx";
import { type Client, useLoad } from "./client.ts";
import { ConnectedAI } from "./connected.tsx";
import { useDraft } from "./editor.tsx";
import {
	ActivityIcon,
	BackIcon,
	ChatIcon,
	MeetingsIcon,
	MemoryIcon,
	ProjectIcon,
	SearchIcon,
	SettingsIcon,
} from "./icons.tsx";
import { useImport } from "./import.tsx";
import { MemoryList, MemoryPage } from "./memory.tsx";
import { BLANK, type MemoryText } from "./memory-fields.tsx";
import { NotePage } from "./notes.tsx";
import { arrowKeys, Menu, Notice } from "./parts.tsx";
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
	"memory",
	"sources",
	"connected",
	"settings",
];
// A memory with an id is one memory's page, not the Memory section.
const isPage = (route: Route) =>
	!SECTIONS.includes(route.view) || (route.view === "memory" && "id" in route);

const TITLES: Partial<Record<Route["view"], string>> = {
	today: "Activity",
	meetings: "Meetings",
	conversations: "AI chats",
	memory: "Memory",
	sources: "Sources",
	connected: "Connected AI",
	settings: "Settings",
};

/** The places that are reached through Settings, and go back to it. */
const inSettings = (route: Route) =>
	route.view === "sources" || route.view === "connected";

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
	// The top strip draws its line only once a page under it has scrolled.
	const [scrolled, setScrolled] = useState(false);
	if (route !== shown) {
		setShown(route);
		setQuery("");
		setScrolled(false);
	}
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

	// A way into or out of Settings goes with its screen; keys must still work.
	const screen = useRef<HTMLDivElement>(null);
	const last = useRef(list.view);
	useEffect(() => {
		// Not as the window opens, so the first Tab still starts at the top.
		if (last.current === list.view) return;
		last.current = list.view;
		if (document.activeElement === document.body) screen.current?.focus();
	}, [list.view]);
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
	// Which of the two was asked for last, so a draft of the other waits.
	// After the window reopens, whichever has a draft.
	const [adding, setAdding] = useState<"memory" | "note">(() =>
		!newMemory[0] && newNote[0] ? "note" : "memory",
	);
	const start = (kind: "memory" | "note") => {
		setAdding(kind);
		if (kind === "note") newNote[1](newNote[0] ?? { title: "", body: "" });
		else newMemory[1](newMemory[0] ?? BLANK);
	};
	// The menu bar's Search… and New Note.
	const [asked, setAsked] = useState(0);
	useEffect(() => {
		const find = () => {
			search.current?.focus();
			search.current?.select();
		};
		const note = () => {
			start("note");
			// A fresh form takes the keys, wherever they were.
			setAsked((times) => times + 1);
			open({ view: "memory" });
			// Not back to the row an open page came from.
			opener.current = null;
		};
		window.addEventListener("scrubjay:search", find);
		window.addEventListener("scrubjay:new-note", note);
		return () => {
			window.removeEventListener("scrubjay:search", find);
			window.removeEventListener("scrubjay:new-note", note);
		};
	});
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
				to.view === (inSettings(list) ? "settings" : list.view) &&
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
				else if (inSettings(route)) open({ view: "settings" });
			}}
		>
			<div className="flex w-52 shrink-0 flex-col border-line border-r">
				{/* Room for the window's traffic lights. */}
				<div className="drag h-[52px] shrink-0" />
				<div className="relative shrink-0 px-2 pb-2">
					<span className="pointer-events-none absolute top-1.5 left-4 text-secondary">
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
						// Tab goes on to the results, not down the sidebar in between.
						onKeyDown={(event) => {
							if (event.key !== "Tab" || event.shiftKey || !query.trim())
								return;
							const first = page.current?.querySelector("button");
							if (!first) return;
							event.preventDefault();
							first.focus();
						}}
					/>
					{!query && (
						<kbd className="caption pointer-events-none absolute top-1.5 right-4 font-sans text-tertiary peer-focus:hidden">
							⌘K
						</kbd>
					)}
				</div>
				<nav
					aria-label="Sections"
					className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-2"
					onKeyDown={arrowKeys}
				>
					{nav({ view: "today" }, ActivityIcon, "Activity")}
					{nav({ view: "meetings" }, MeetingsIcon, "Meetings")}
					{nav({ view: "conversations" }, ChatIcon, "AI chats")}
					{nav(
						{ view: "memory" },
						MemoryIcon,
						"Memory",
						proposed?.memories.length
							? `${proposed.memories.length}${proposed.nextCursor ? "+" : ""}`
							: undefined,
					)}
					{(projects.failed || !!projects.data?.projects.length) && (
						<h2 className="label px-2 pt-4">Projects</h2>
					)}
					{projects.failed && (
						<Notice onRetry={projects.retry}>Couldn't load projects.</Notice>
					)}
					{projects.data?.projects.map((p) =>
						nav({ view: "project", id: p.id }, ProjectIcon, p.name),
					)}
					<div className="mt-auto flex flex-col pt-4">
						{nav({ view: "settings" }, SettingsIcon, "Settings")}
					</div>
				</nav>
			</div>
			<main className="@container flex min-w-0 flex-1 flex-col">
				{/* Nothing but the way back, and somewhere to drag the window by. */}
				<header
					className={`drag page-gutter flex h-10 shrink-0 items-center overflow-hidden border-b ${covered && scrolled ? "border-line" : "border-transparent"}`}
				>
					{!query.trim() && (isPage(route) || inSettings(route)) && (
						<div className="column w-full px-3">
							{/* The chevron hangs, so the word starts on the page's edge. */}
							<button
								type="button"
								className="button button-ghost -ml-7 pl-1.5"
								onClick={() =>
									isPage(route) ? onRoute(list) : open({ view: "settings" })
								}
							>
								<BackIcon />
								{isPage(route) ? title : "Settings"}
							</button>
						</div>
					)}
				</header>
				<div className="relative min-h-0 flex-1">
					{/*
					 * The list stays mounted, so it keeps its scroll position. It is hidden
					 * rather than painted over, as the window has no background of its own.
					 */}
					<div
						ref={screen}
						tabIndex={-1}
						className={`flex h-full flex-col outline-none! ${covered ? "invisible" : ""}`}
						inert={covered}
					>
						<div className="page-gutter shrink-0 overflow-hidden pt-2">
							<div className="column flex items-center gap-3 px-3">
								<h1 className="title min-w-0 flex-1">{title}</h1>
								{list.view === "memory" && (
									<Menu
										label="Add"
										buttonRef={add}
										items={[
											{ label: "Fact", onSelect: () => start("memory") },
											{ label: "Note", onSelect: () => start("note") },
										]}
									>
										Add
									</Menu>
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
										<>
											<div className="grouped mb-3">
												{[
													{ view: "sources" as const },
													{ view: "connected" as const },
												].map((to) => (
													<button
														key={to.view}
														type="button"
														className="list-row w-full text-left"
														onClick={() => open(to)}
													>
														<span className="flex-1">{TITLES[to.view]}</span>
														<span className="rotate-180 text-secondary">
															<BackIcon />
														</span>
													</button>
												))}
											</div>
											<Settings client={client} />
										</>
									)}
								</div>
							</div>
						) : list.view === "memory" && adding === "note" && newNote[0] ? (
							<NewNote
								key={asked}
								client={client}
								draft={newNote}
								onClose={() => add.current?.focus()}
								onMade={(id) => made("memory", { view: "note", id })}
							/>
						) : list.view === "memory" &&
							adding === "memory" &&
							newMemory[0] ? (
							<NewMemory
								client={client}
								projects={projects.data?.projects ?? []}
								draft={newMemory}
								onClose={() => add.current?.focus()}
								onMade={(id) => made("memory", { view: "memory", id })}
							/>
						) : list.view === "memory" ? (
							<MemoryList
								client={client}
								projects={projects.data?.projects ?? []}
								waiting={proposed?.memories ?? []}
								onOpen={open}
								onAdd={start}
							/>
						) : list.view === "today" ? (
							<Activity client={client} now={now} onOpen={open} />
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
							onScrollCapture={(event) => {
								const box = event.target as HTMLElement;
								if (box.classList.contains("page-gutter"))
									setScrolled(box.scrollTop > 0);
							}}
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
