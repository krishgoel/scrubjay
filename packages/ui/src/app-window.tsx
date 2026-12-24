import { useCallback, useEffect, useRef, useState } from "react";
import { ApprovalSheet, type ConnectRequest } from "./approval.tsx";
import { type Client, useLoad } from "./client.ts";
import { ConnectedAI } from "./connected.tsx";
import { MemoryList, MemoryPage } from "./memory.tsx";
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
	const [list, setList] = useState<Route>(
		isPage(route) ? { view: "today" } : route,
	);
	if (!isPage(route) && route !== list) setList(route);

	// A place opened from outside, such as the menu, must not hide behind a search.
	const [shown, setShown] = useState(route);
	if (route !== shown) {
		setShown(route);
		setQuery("");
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

	const nav = (to: Route, label: string, badge?: string) => (
		<button
			key={label}
			type="button"
			className="row aria-[current=page]:bg-surface-strong aria-[current=page]:font-semibold"
			aria-current={
				to.view === list.view &&
				("id" in to ? "id" in list && to.id === list.id : true)
					? "page"
					: undefined
			}
			onClick={() => open(to)}
		>
			<span className="min-w-0 flex-1 truncate">{label}</span>
			{badge && (
				<span className="text-accent-text tabular-nums">{badge} new</span>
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
				if (query) {
					setQuery("");
					// The focused result is about to go.
					search.current?.focus();
				} else if (isPage(route)) onRoute(list);
			}}
		>
			<div className="flex w-52 shrink-0 flex-col border-line border-r bg-surface">
				{/* Room for the window's traffic lights. */}
				<div className="drag h-[52px] shrink-0" />
				<nav
					aria-label="Sections"
					className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pb-2"
					onKeyDown={arrowKeys}
				>
					{nav({ view: "today" }, "Today")}
					{nav({ view: "meetings" }, "Meetings")}
					{nav({ view: "conversations" }, "Conversations")}
					{nav({ view: "notes" }, "Notes")}
					{nav(
						{ view: "memory" },
						"Memory",
						proposed?.memories.length
							? `${proposed.memories.length}${proposed.nextCursor ? "+" : ""}`
							: undefined,
					)}
					<h2 className="label">Projects</h2>
					{projects.failed && (
						<Notice onRetry={projects.retry}>Couldn't load projects.</Notice>
					)}
					{projects.data?.projects.length === 0 && (
						<p className="px-2 text-tertiary">None yet.</p>
					)}
					{projects.data?.projects.map((p) =>
						nav({ view: "project", id: p.id }, p.name),
					)}
					<div className="mt-auto pt-4">
						{nav({ view: "sources" }, "Sources")}
						{nav({ view: "connected" }, "Connected AI")}
						{nav({ view: "settings" }, "Settings")}
					</div>
				</nav>
			</div>
			<main className="flex min-w-0 flex-1 flex-col">
				<header className="drag page-gutter flex h-[52px] shrink-0 items-center overflow-hidden">
					<input
						ref={search}
						type="search"
						className="field mx-auto block w-full max-w-[712px]"
						placeholder="Search or ask…  ⌘K"
						aria-label="Search or ask"
						aria-keyshortcuts="Meta+K"
						maxLength={200}
						value={query}
						onChange={(event) => setQuery(event.target.value)}
					/>
				</header>
				<div className="relative min-h-0 flex-1">
					{/*
					 * The list stays mounted, so it keeps its scroll position. It is hidden
					 * rather than painted over, as the window has no background of its own.
					 */}
					<div
						className={`flex h-full flex-col ${covered ? "invisible" : ""}`}
						inert={covered}
					>
						<div className="page-gutter shrink-0 overflow-hidden pt-2">
							<h1 className="mx-auto max-w-[712px] px-3 font-bold text-[26px] tracking-tight">
								{project?.name ?? TITLES[list.view]}
							</h1>
						</div>
						{list.view === "sources" ||
						list.view === "connected" ||
						list.view === "settings" ? (
							<div className="page-gutter min-h-0 flex-1 overflow-y-auto pt-4 pb-8">
								<div className="mx-auto max-w-[712px] px-3">
									{list.view === "sources" ? (
										<Sources client={client} now={now} />
									) : list.view === "connected" ? (
										<ConnectedAI client={client} now={now} onReview={ask} />
									) : (
										<Settings client={client} />
									)}
								</div>
							</div>
						) : list.view === "notes" ? (
							<NoteList client={client} onOpen={open} />
						) : list.view === "memory" ? (
							<MemoryList
								client={client}
								projects={projects.data?.projects ?? []}
								onOpen={open}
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
						<div className="absolute inset-0 flex flex-col">
							{query.trim() ? (
								// biome-ignore lint/a11y/noStaticElementInteractions: arrow keys between results.
								<div
									className="page-gutter h-full overflow-y-auto py-3"
									onKeyDown={arrowKeys}
								>
									<div className="mx-auto max-w-[712px]">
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
									onBack={() => onRoute(list)}
								/>
							) : route.view === "note" ? (
								<NotePage
									key={route.id}
									client={client}
									id={route.id}
									now={now}
									onBack={() => onRoute(list)}
								/>
							) : route.view === "memory" && "id" in route ? (
								<MemoryPage
									key={route.id}
									client={client}
									id={route.id}
									now={now}
									onOpen={open}
									onBack={() => onRoute(list)}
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
