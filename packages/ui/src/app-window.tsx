import { useEffect, useRef, useState } from "react";
import { type Client, useLoad } from "./client.ts";
import { BackIcon } from "./icons.tsx";
import { arrowKeys, Notice } from "./parts.tsx";
import { Reader } from "./reader.tsx";
import type { Route } from "./route.ts";
import { SearchResults } from "./search.tsx";
import { Timeline } from "./timeline.tsx";

/** Views that open over the list the user was reading. */
/** The places with a list of their own. Anything else opens over one. */
const SECTIONS = ["today", "meetings", "conversations", "project"];
const isPage = (route: Route) => !SECTIONS.includes(route.view);

const TITLES: Partial<Record<Route["view"], string>> = {
	today: "Today",
	meetings: "Meetings",
	conversations: "Conversations",
};

const loadProjects = (client: Client) => client.call("projects.list", {});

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
	const project =
		list.view === "project"
			? projects.data?.projects.find((p) => p.id === list.id)
			: undefined;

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
		const to = opener.current;
		if (covered || !to) return;
		opener.current = null;
		// A search result is gone by now, so its place is the search box.
		(to.isConnected ? to : search.current)?.focus();
	}, [covered]);

	const nav = (to: Route, label: string) => (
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
			<span className="truncate">{label}</span>
		</button>
	);

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: Escape leaves search or a page.
		<div
			className="flex h-screen"
			onKeyDown={(event) => {
				if (event.key !== "Escape") return;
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
				</nav>
			</div>
			<main className="flex min-w-0 flex-1 flex-col">
				<header className="drag flex h-[52px] shrink-0 items-center px-6">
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
						<h1 className="mx-auto w-full max-w-[712px] px-3 pt-2 font-bold text-[26px] tracking-tight">
							{project?.name ?? TITLES[list.view]}
						</h1>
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
					</div>
					{covered && (
						<div className="absolute inset-0 flex flex-col">
							{query.trim() ? (
								// biome-ignore lint/a11y/noStaticElementInteractions: arrow keys between results.
								<div
									className="mx-auto w-full max-w-[760px] overflow-y-auto px-6 py-3"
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
									onBack={() => onRoute(list)}
								/>
							) : (
								<div className="px-6 py-3">
									<button
										type="button"
										className="button button-ghost"
										// biome-ignore lint/a11y/noAutofocus: keyboard users land inside the page they opened.
										autoFocus
										onClick={() => onRoute(list)}
									>
										<BackIcon />
										Back
									</button>
									<Notice>This screen isn't built yet.</Notice>
								</div>
							)}
						</div>
					)}
				</div>
			</main>
		</div>
	);
}
