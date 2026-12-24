import type { DesktopOutput } from "@scrubjay/core";
import { useCallback, useEffect, useState } from "react";
import { type Client, useLoad } from "./client.ts";
import { SafeMarkdown } from "./markdown.tsx";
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

/** Matches for `query`, with the choice to have it answered instead. */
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
	const [asked, setAsked] = useState<string>();
	const [attempt, setAttempt] = useState(0);
	// An edited question is a new one: typing the old one again must not ask it.
	if (asked !== undefined && asked !== query) setAsked(undefined);
	return (
		<>
			<Row
				title={`Ask “${query}”`}
				detail="↵"
				onClick={() => setAsked(query)}
			/>
			{asked === query && (
				<Answer
					key={attempt}
					client={client}
					question={asked}
					onRetry={() => setAttempt(attempt + 1)}
				/>
			)}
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

interface Reply {
	text: string;
	done: boolean;
	error: string | null;
}
const waiting: Reply = { text: "", done: false, error: null };

/** Streams one answer, and stops it if the question goes away. */
function Answer({
	client,
	question,
	onRetry,
}: {
	client: Client;
	question: string;
	onRetry: () => void;
}) {
	const [reply, setReply] = useState(waiting);
	useEffect(() => {
		// Pieces can arrive before `ask.start` says which id is ours.
		const replies = new Map<string, Reply>();
		let id: string | undefined;
		let left = false;
		const update = (askId: string, change: (old: Reply) => Reply) => {
			replies.set(askId, change(replies.get(askId) ?? waiting));
			if (askId === id) setReply(replies.get(askId) ?? waiting);
		};
		const cancel = (askId: string) =>
			void client.call("ask.cancel", { askId }).catch(() => {});
		const stops = [
			client.on("ask.delta", ({ askId, text }) =>
				update(askId, (old) => ({ ...old, text: old.text + text })),
			),
			client.on("ask.done", ({ askId, error }) =>
				update(askId, (old) => ({ ...old, done: true, error })),
			),
		];
		setReply(waiting);
		client.call("ask.start", { question }).then(
			({ askId }) => {
				if (left) return cancel(askId);
				id = askId;
				setReply(replies.get(askId) ?? waiting);
			},
			() => setReply({ text: "", done: true, error: "Couldn't ask." }),
		);
		return () => {
			left = true;
			for (const stop of stops) stop();
			if (id && !replies.get(id)?.done) cancel(id);
		};
	}, [client, question]);

	return (
		<section aria-label="Answer" aria-busy={!reply.done} className="px-2 py-2">
			{reply.text && <SafeMarkdown text={reply.text} />}
			{!reply.done && !reply.text && <p role="status">Thinking…</p>}
			{reply.error && (
				<div className="flex items-center gap-3">
					<p role="alert" className="text-danger-text">
						{reply.error}
					</p>
					<button type="button" className="button" onClick={onRetry}>
						Try again
					</button>
				</div>
			)}
		</section>
	);
}
