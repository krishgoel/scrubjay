import {
	type DesktopOutput,
	describeReport,
	type ImportReport,
	type SourceKind,
} from "@scrubjay/core";
import { useEffect, useState } from "react";
import { type Client, useLoad } from "./client.ts";
import { ago, SOURCE_NAMES } from "./format.ts";
import { Notice } from "./parts.tsx";
import { useAction } from "./use-action.ts";

type Source = DesktopOutput<"sources.list">["sources"][number];

const loadSources = (client: Client) => client.call("sources.list", {});

export function Sources({ client, now }: { client: Client; now: Date }) {
	const { data, failed, retry } = useLoad(client, loadSources);
	/** How much each source that is syncing has read. */
	const [reading, setReading] = useState<Partial<Record<SourceKind, number>>>(
		{},
	);
	const [report, setReport] = useState<ImportReport>();
	const importing = useAction();
	useEffect(
		() =>
			client.on("sync.progress", ({ kind, read, done }) =>
				setReading(({ [kind]: _, ...others }) =>
					done ? others : { ...others, [kind]: read },
				),
			),
		[client],
	);
	if (!data)
		return failed ? (
			<Notice onRetry={retry}>Couldn't load your sources.</Notice>
		) : (
			<Notice>Loading…</Notice>
		);
	return (
		<>
			<button
				type="button"
				className="button"
				disabled={importing.busy}
				onClick={() =>
					importing.run(async () => {
						setReport(undefined);
						const result = await client.call("sources.importFile", {});
						setReport(result.report ?? undefined);
					})
				}
			>
				{importing.busy ? "Importing…" : "Import a file…"}
			</button>
			{importing.failed && (
				<p role="alert" className="pt-2 text-danger-text">
					Couldn't import that file.
				</p>
			)}
			{report && (
				<p role="status" className="selectable pt-2">
					{describeReport(report)}
				</p>
			)}
			{data.sources.length === 0 && <Notice>No sources yet.</Notice>}
			<ul className={data.sources.length ? "grouped mt-3" : ""}>
				{data.sources.map((source) => (
					<SourceRow
						key={source.kind}
						client={client}
						source={source}
						read={reading[source.kind]}
						now={now}
					/>
				))}
			</ul>
		</>
	);
}

function SourceRow({
	client,
	source: { kind, paused, lastError, lastSyncedAt },
	read,
	now,
}: {
	client: Client;
	source: Source;
	read: number | undefined;
	now: Date;
}) {
	const action = useAction();
	// Its own, so a sync that is still running can be paused.
	const pausing = useAction();
	let state = lastSyncedAt
		? `Synced ${ago(lastSyncedAt, now)}`
		: "Not synced yet";
	if (read !== undefined) state = `Syncing… ${read} read`;
	else if (paused) state = `Paused · ${state}`;
	else if (lastError) state = lastError;
	const failed = pausing.failed || (action.failed && read === undefined);
	if (failed) state = "That didn't work.";
	const problem = failed || (!paused && !!lastError);
	return (
		<li className="list-row">
			<span className="min-w-0 flex-1">
				<span className="font-semibold">{SOURCE_NAMES[kind]}</span>
				<span
					className={`selectable block ${problem ? "text-danger-text" : "text-secondary"}`}
				>
					{state}
				</span>
			</span>
			{!paused && (
				<button
					type="button"
					className="button button-ghost"
					aria-label={`Pause: ${SOURCE_NAMES[kind]}`}
					disabled={pausing.busy}
					onClick={() =>
						pausing.run(() =>
							client.call("sources.pause", { kind, paused: true }),
						)
					}
				>
					Pause
				</button>
			)}
			<button
				type="button"
				className="button"
				aria-label={`${paused ? "Resume" : lastError ? "Try again" : "Sync now"}: ${SOURCE_NAMES[kind]}`}
				disabled={action.busy || read !== undefined}
				onClick={() =>
					action.run(() =>
						paused
							? client.call("sources.pause", { kind, paused: false })
							: client.call("sources.sync", { kind }),
					)
				}
			>
				{paused ? "Resume" : lastError ? "Try again" : "Sync now"}
			</button>
		</li>
	);
}
