import type { DesktopOutput } from "@scrubjay/core";
import { useCallback, useEffect, useState } from "react";
import { type Client, useLoad } from "./client.ts";
import { Notice, Row } from "./parts.tsx";
import type { Route } from "./route.ts";

export type SearchResult = DesktopOutput<"search.query">["results"][number];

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

export function SearchResults({
	client,
	query,
	onOpen,
}: {
	client: Client;
	query: string;
	onOpen: (route: Route) => void;
}) {
	// One search once typing pauses, not one per key.
	const settled = useSettled(query, 150);
	const load = useCallback(
		(client: Client) =>
			settled === undefined
				? new Promise<never>(() => {})
				: client.call("search.query", {
						query: settled,
						in: ["memory", "notes", "meetings", "conversations"],
						limit: 8,
					}),
		[settled],
	);
	const { data, failed, retry } = useLoad(client, load);
	if (failed) return <Notice onRetry={retry}>Search didn't work.</Notice>;
	if (!data) return <Notice>Searching…</Notice>;
	if (data.results.length === 0) return <Notice>Nothing matches.</Notice>;
	return (
		<ul aria-label="Search results">
			{data.results.map((result) => (
				<li key={result.id}>
					<Row
						title={result.title || result.passage}
						detail={result.type}
						onClick={() => onOpen(routeTo(result))}
					/>
				</li>
			))}
		</ul>
	);
}
