import { useEffect, useRef, useState } from "react";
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

/** Views that open over the list the user was reading. */
const isPage = (route: Route) => "id" in route && route.view !== "project";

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

	const projects = useLoad(client, loadProjects);
	const proposed = useLoad(client, loadProposed).data;
	const project =
		list.view === "project"
			? projects.data?.projects.find((p) => p.id === list.id)
			: undefined;

	// The sheet keeps the request it opened with: a newer one must not take its
	// place under the pointer.
	const [asking, setAsking] = useState<ConnectRequest>();
	useEffect(
		() =>
			client.on("connect.requested", (request) =>
				setAsking((shown) => shown ?? request),
			),
		[client],
	);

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
		if (isPage(next)) opener.current = document.activeElement as HTMLElement;
		setQuery("");
		onRoute(next);
	};
	const covered = isPage(route) || query.trim() !== "";
	useEffect(() => {
		if (!covered) opener.current?.focus();
	}, [covered]);

	const nav = (to: Route, label: string, badge?: string) => (
		<button
			key={label}
			type="button"
			className="row aria-[current=page]:bg-surface aria-[current=page]:font-semibold"
			aria-current={
				to.view === list.view &&
				("id" in to ? "id" in list && to.id === list.id : true)
					? "page"
					: undefined
			}
			onClick={() => open(to)}
		>
			<span className="min-w-0 flex-1 truncate">{label}</span>
			{badge && <span className="text-accent tabular-nums">{badge} new</span>}
		</button>
	);

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: Escape leaves search or a page.
		<div
			className="flex h-full bg-background"
			onKeyDown={(event) => {
				if (event.key !== "Escape") return;
				if (query) setQuery("");
				else if (isPage(route)) onRoute(list);
			}}
		>
			<nav
				aria-label="Sections"
				className="flex w-48 shrink-0 flex-col overflow-y-auto border-line border-r bg-surface p-2 pt-4"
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
				</div>
			</nav>
			<main className="flex min-w-0 flex-1 flex-col">
				<div className="px-6 pt-3">
					<input
						ref={search}
						type="search"
						className="field mx-auto block w-full max-w-2xl"
						placeholder="Search or ask…  ⌘K"
						aria-label="Search or ask"
						aria-keyshortcuts="Meta+K"
						maxLength={200}
						value={query}
						onChange={(event) => setQuery(event.target.value)}
					/>
				</div>
				<div className="relative min-h-0 flex-1">
					{/* The list stays mounted underneath, so it keeps its scroll position. */}
					<div className="flex h-full flex-col" inert={covered}>
						<h1 className="mx-auto w-full max-w-2xl px-2 pt-5 font-bold text-2xl">
							{project?.name ?? TITLES[list.view]}
						</h1>
						{list.view === "sources" ||
						list.view === "connected" ||
						list.view === "settings" ? (
							<div className="min-h-0 flex-1 overflow-y-auto px-6 pt-4 pb-8">
								<div className="mx-auto max-w-2xl px-2">
									{list.view === "sources" ? (
										<Sources client={client} now={now} />
									) : list.view === "connected" ? (
										<ConnectedAI
											client={client}
											now={now}
											onReview={setAsking}
										/>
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
						<div className="absolute inset-0 flex flex-col bg-background">
							{query.trim() ? (
								// biome-ignore lint/a11y/noStaticElementInteractions: arrow keys between results.
								<div
									className="mx-auto w-full max-w-2xl overflow-y-auto px-6 py-3"
									onKeyDown={arrowKeys}
								>
									<SearchResults
										client={client}
										query={query.trim()}
										onOpen={open}
									/>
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
					onClose={() => setAsking(undefined)}
				/>
			)}
		</div>
	);
}
