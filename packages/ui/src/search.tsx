import type { DesktopOutput } from "@scrubjay/core";
import { useCallback, useEffect, useState } from "react";
import { type Client, useLoad } from "./client.ts";
import { Notice, Row } from "./parts.tsx";
import type { Route } from "./route.ts";

export type SearchResult = DesktopOutput<"search.query">["results"][number];

export const routeTo = (result: SearchResult): Route =>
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
export function useSearch(client: Client, query: string, limit: number) {
	const settled = useSettled(query, 150);
	const load = useCallback(
		(client: Client) =>
			settled
				? client.call("search.query", {
						query: settled,
						in: ["memory", "notes", "meetings", "conversations"],
						limit,
					})
				: new Promise<never>(() => {}),
		[settled, limit],
	);
	// An answer to an earlier query is dropped, however late it comes.
	return { settled, ...useLoad(client, load) };
}

/** Matches for `query`, as rows. */
export function SearchResults({
	client,
	query,
	onOpen,
}: {
	client: Client;
	query: string;
	onOpen: (route: Route) => void;
}) {
	const { data, failed, retry } = useSearch(client, query, 8);
	return (
		<>
			{failed && <Notice onRetry={retry}>Search didn't work.</Notice>}
			{!failed && !data && <Notice>Searching…</Notice>}
			{data?.results.length === 0 && <Notice>Nothing matches.</Notice>}
			<ul aria-label="Search results">
				{data?.results.map((result) => (
					<li key={result.id}>
						<Row
							title={result.title || result.passage}
							detail={result.type.replace(/^./, (c) => c.toUpperCase())}
							onClick={() => onOpen(routeTo(result))}
						/>
					</li>
				))}
			</ul>
		</>
	);
}
