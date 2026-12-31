import type { ProjectId, SourceKind } from "@scrubjay/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { Activity } from "./activity.tsx";
import { NewMemory, NewNote, type NoteText } from "./add.tsx";
import { ApprovalSheet, type ConnectRequest } from "./approval.tsx";
import { type Client, useLoad } from "./client.ts";
import { useDraft } from "./editor.tsx";
import { SOURCE_NAMES } from "./format.ts";
import { BackIcon, PlusIcon, SearchIcon, SettingsIcon } from "./icons.tsx";
import { useImport } from "./import.tsx";
import { FILTERS, type Filter, MemoryList, MemoryPage } from "./memory.tsx";
import { BLANK, type MemoryText } from "./memory-fields.tsx";
import { NotePage } from "./notes.tsx";
import { Menu } from "./parts.tsx";
import { Reader } from "./reader.tsx";
import type { Route } from "./route.ts";
import { SearchBar } from "./search-bar.tsx";
import { SettingsPage } from "./settings-page.tsx";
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
	memory: "Memory",
	settings: "Settings",
};
const KINDS = [
	{ view: "today", label: "All" },
	{ view: "meetings", label: "Meetings" },
	{ view: "conversations", label: "AI chats" },
] as const;

const SETTINGS: Route = { view: "settings" };
/** Sources and connected AIs are parts of Settings; their routes land on it. */
const placeOf = (route: Route) =>
	route.view === "sources" || route.view === "connected" ? SETTINGS : route;

const loadProjects = (client: Client) => client.call("projects.list", {});
const loadProposed = (client: Client) =>
	client.call("memories.list", { status: "proposed" });

/** The full window. The caller holds the route, so the menu can open it anywhere. */
export function AppWindow({
	client,
	route,
	onRoute,
	now: fixedNow,
}: {
	client: Client;
	route: Route;
	onRoute: (route: Route) => void;
	now?: Date;
}) {
	const [clock, setClock] = useState(() => new Date());
	const now = fixedNow ?? clock;
	useEffect(() => {
		if (fixedNow) return;
		const refresh = () => setClock(new Date());
		const timer = window.setInterval(refresh, 60_000);
		window.addEventListener("focus", refresh);
		return () => {
			window.clearInterval(timer);
			window.removeEventListener("focus", refresh);
		};
	}, [fixedNow]);
	const [searching, setSearching] = useState(false);
	const importing = useImport(client);
	const newMemory = useDraft<MemoryText>("new memory");
	const newNote = useDraft<NoteText>("new note");
	const add = useRef<HTMLButtonElement>(null);
	const [list, setList] = useState<Route>(
		isPage(route) ? { view: "today" } : placeOf(route),
	);
	if (!isPage(route) && placeOf(route) !== list) setList(placeOf(route));

	// A place opened from outside, such as the menu, must not hide behind the bar.
	const [shown, setShown] = useState(route);
	// The top strip draws its line only once a page under it has scrolled.
	const [scrolled, setScrolled] = useState(false);
	if (route !== shown) {
		setShown(route);
		setSearching(false);
		setScrolled(false);
	}
	const projects = useLoad(client, loadProjects);
	const proposed = useLoad(client, loadProposed).data;
	// What Activity is narrowed to. A project's own route is all of its activity.
	const kind =
		list.view === "meetings" || list.view === "conversations"
			? list.view
			: "today";
	const project =
		list.view === "project"
			? list.id
			: "project" in list
				? list.project
				: undefined;
	const title = TITLES[list.view] ?? "Activity";
	const [memoryFilter, setMemoryFilter] = useState<Filter>("All");
	const [source, setSource] = useState<SourceKind>();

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

	const search = useRef<HTMLButtonElement>(null);
	const settings = useRef<HTMLButtonElement>(null);
	/** Where Settings goes back to. */
	const before = useRef<Route>({ view: "today" });
	if (list.view !== "settings") before.current = list;
	const leaveSettings = () => {
		settings.current?.focus();
		onRoute(before.current);
	};
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.metaKey && event.key === "k") {
				event.preventDefault();
				// Not over the sheet: it asks for an answer first.
				if (asking) return;
				// Closed by the dialog itself, so focus goes back where it was.
				const bar = document.querySelector<HTMLDialogElement>(".search-bar");
				if (bar) bar.close();
				else setSearching(true);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [asking]);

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
		onRoute(next);
	};
	const covered = isPage(route);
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
		// A row that has gone leaves focus to the search button.
		(to.isConnected ? to : search.current)?.focus();
	}, [covered]);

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
	const note = () => {
		start("note");
		// A fresh form takes the keys, wherever it was opened from.
		setAsked((times) => times + 1);
		open({ view: "memory" });
		opener.current = null;
	};
	useEffect(() => {
		const find = () => {
			if (!asking) setSearching(true);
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
	const tab = (to: Route, label: string, on: boolean, badge?: string) => (
		<button
			type="button"
			className="py-1 text-secondary aria-[current=page]:text-foreground"
			aria-current={on ? "page" : undefined}
			onClick={() => open(to)}
		>
			{label}
			{badge && (
				<span className="caption pl-1.5 tabular-nums">
					{badge}
					<span className="sr-only"> to review</span>
				</span>
			)}
		</button>
	);
	const filter = (to: Route, label: string, on: boolean) => (
		<button
			key={label}
			type="button"
			className="button button-ghost first-of-type:-ml-[0.7rem] aria-pressed:bg-surface-strong aria-pressed:text-foreground"
			aria-pressed={on}
			onClick={() => open(to)}
		>
			{label}
		</button>
	);
	/** The same kinds, narrowed to a project or to none. */
	const narrowed = (view: (typeof KINDS)[number]["view"], id = project) =>
		({ view, ...(id && { project: id }) }) as Route;

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: Escape leaves a page.
		<div
			className="flex h-screen flex-col"
			onKeyDown={(event) => {
				// The sheet closes itself; the same key must not also leave the page.
				if (event.key !== "Escape" || asking || searching) return;
				// An open menu takes it, and closes itself.
				if (document.querySelector(":popover-open")) return;
				if (isPage(route)) onRoute(list);
				else if (list.view === "settings") leaveSettings();
			}}
		>
			{/* The window's title bar: it moves the window, past the traffic lights. */}
			<header className="drag flex h-[52px] shrink-0 items-center gap-4 pr-3 pl-[88px]">
				<nav aria-label="Sections" className="flex gap-4">
					{tab(
						{ view: "today" },
						"Activity",
						list.view !== "memory" && list.view !== "settings",
					)}
					{tab(
						{ view: "memory" },
						"Memory",
						list.view === "memory",
						proposed?.memories.length
							? `${proposed.memories.length}${proposed.nextCursor ? "+" : ""}`
							: undefined,
					)}
				</nav>
				<button
					ref={search}
					type="button"
					className="button button-ghost ml-auto"
					aria-label="Search"
					aria-keyshortcuts="Meta+K"
					onClick={() => setSearching(true)}
				>
					<SearchIcon />
					<kbd className="caption font-sans">⌘K</kbd>
				</button>
				<button
					ref={settings}
					type="button"
					className="button button-ghost icon-button -ml-3 aria-[current=page]:text-foreground"
					aria-label="Settings"
					title="Settings"
					aria-current={list.view === "settings" ? "page" : undefined}
					onClick={() => open({ view: "settings" })}
				>
					<SettingsIcon />
				</button>
			</header>
			<main className="@container flex min-h-0 min-w-0 flex-1 flex-col">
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
						<h1 className="sr-only">{title}</h1>
						{list.view === "settings" ? (
							<div className="settings-gutter shrink-0 overflow-hidden">
								<div className="settings-column relative flex h-11 items-center">
									<button
										type="button"
										className="button button-ghost icon-button absolute right-full"
										aria-label="Back from Settings"
										onClick={leaveSettings}
									>
										<BackIcon />
									</button>
									<span className="font-semibold">Settings</span>
								</div>
							</div>
						) : (
							<div className="page-gutter shrink-0 overflow-hidden">
								<div className="column flex flex-wrap items-center gap-1 px-3">
									{list.view === "memory" ? (
										<>
											<fieldset className="flex gap-1">
												<legend className="sr-only">Show</legend>
												{FILTERS.map((name) => (
													<button
														key={name}
														type="button"
														className="button button-ghost first-of-type:-ml-[0.7rem] aria-pressed:bg-surface-strong aria-pressed:text-foreground"
														aria-pressed={memoryFilter === name}
														onClick={() => setMemoryFilter(name)}
													>
														{name}
													</button>
												))}
											</fieldset>
											<span className="ml-auto">
												<Menu
													label="Add"
													icon={<PlusIcon />}
													buttonRef={add}
													items={[
														{ label: "Fact", onSelect: () => start("memory") },
														{ label: "Note", onSelect: () => start("note") },
													]}
												/>
											</span>
										</>
									) : (
										<fieldset className="flex flex-wrap items-center gap-1">
											<legend className="sr-only">Show</legend>
											{KINDS.map(({ view, label }) =>
												filter(narrowed(view), label, kind === view),
											)}
											{!!projects.data?.projects.length && (
												<select
													aria-label="Project"
													// As wide as what's chosen, not the longest name.
													className="button button-ghost [field-sizing:content]"
													value={project ?? ""}
													onChange={(event) =>
														onRoute(
															narrowed(kind, event.target.value as ProjectId),
														)
													}
												>
													<option value="">Any project</option>
													{projects.data.projects.map((p) => (
														<option key={p.id} value={p.id}>
															{p.name}
														</option>
													))}
												</select>
											)}
											<select
												aria-label="Source"
												className="button button-ghost [field-sizing:content]"
												value={source ?? ""}
												onChange={(event) =>
													setSource(
														(event.currentTarget.value || undefined) as
															| SourceKind
															| undefined,
													)
												}
											>
												<option value="">Any source</option>
												{Object.entries(SOURCE_NAMES).map(([kind, name]) => (
													<option key={kind} value={kind}>
														{name}
													</option>
												))}
											</select>
											{projects.failed && (
												<button
													type="button"
													className="button button-ghost"
													onClick={projects.retry}
												>
													Couldn't load projects. Try again
												</button>
											)}
										</fieldset>
									)}
								</div>
							</div>
						)}
						{list.view === "settings" ? (
							<div className="settings-gutter min-h-0 flex-1 overflow-y-auto pt-3 pb-8">
								<div className="settings-column">
									<SettingsPage
										client={client}
										now={now}
										importing={importing}
										to={route}
										onReview={ask}
									/>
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
								filter={memoryFilter}
							/>
						) : kind === "today" ? (
							<Activity
								key={`${project ?? ""} ${source ?? ""}`}
								client={client}
								project={project}
								source={source}
								now={now}
								onOpen={open}
								onNewNote={note}
							/>
						) : (
							<Timeline
								key={`${kind} ${project ?? ""} ${source ?? ""}`}
								client={client}
								filter={{
									kind: kind === "meetings" ? "meeting" : "conversation",
									project,
									source,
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
							<div
								className={`page-gutter flex h-9 shrink-0 items-center overflow-hidden border-b ${scrolled ? "border-line" : "border-transparent"}`}
							>
								<div className="column w-full px-3">
									{/* The chevron hangs, so the word starts on the page's edge. */}
									<button
										type="button"
										className="button button-ghost -ml-7 pl-1.5"
										onClick={() => onRoute(list)}
									>
										<BackIcon />
										{title}
									</button>
								</div>
							</div>
							<div className="min-h-0 flex-1">
								{route.view === "record" ? (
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
						</div>
					)}
				</div>
			</main>
			{/* An approval opens above it, and what was typed stays underneath. */}
			{searching && (
				<SearchBar
					client={client}
					now={now}
					onOpen={open}
					onClose={() => setSearching(false)}
				/>
			)}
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
