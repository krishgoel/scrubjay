import type { DesktopOutput } from "@scrubjay/core";
import { useCallback } from "react";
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

export function SearchResults({
	client,
	query,
	onOpen,
}: {
	client: Client;
	query: string;
	onOpen: (route: Route) => void;
}) {
	const load = useCallback(
		(client: Client) =>
			client.call("search.query", {
				query,
				in: ["memory", "notes", "meetings", "conversations"],
				limit: 8,
			}),
		[query],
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
