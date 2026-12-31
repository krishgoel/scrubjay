import type { DesktopOutput, SourceKind } from "@scrubjay/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { type Client, useLoad } from "./client.ts";
import { ago, SOURCE_NAMES } from "./format.ts";
import { ImportIcon, SyncIcon } from "./icons.tsx";
import { EXPORTS, ImportExport, type useImport } from "./import.tsx";
import { Menu, Notice } from "./parts.tsx";
import { useAction } from "./use-action.ts";

type Source = DesktopOutput<"sources.list">["sources"][number];

const loadSources = (client: Client) => client.call("sources.list", {});

export function Sources({
	client,
	now,
	importing,
	onSettled,
}: {
	/** Its rows are in: what is below has moved to where it stays. */
	onSettled?: () => void;
	client: Client;
	now: Date;
	importing: ReturnType<typeof useImport>;
}) {
	const { data, failed, retry } = useLoad(client, loadSources);
	const today = new Date(
		now.getFullYear(),
		now.getMonth(),
		now.getDate(),
	).toISOString();
	const requestedDay = useRef(today);
	const loadSummary = useCallback(async (client: Client) => {
		const day = requestedDay.current;
		return { day, ...(await client.call("sources.summary", { today: day })) };
	}, []);
	const summary = useLoad(client, loadSummary);
	useEffect(() => {
		if (requestedDay.current === today) return;
		requestedDay.current = today;
		summary.retry();
	}, [today, summary.retry]);
	const byKind = new Map(summary.data?.sources.map((row) => [row.kind, row]));
	const currentDay = summary.data?.day === today;
	/** How much each source that is syncing has read. */
	const [reading, setReading] = useState<Partial<Record<SourceKind, number>>>(
		{},
	);
	const settled = (!!data || failed) && (!!summary.data || summary.failed);
	useEffect(() => {
		if (settled) onSettled?.();
	}, [settled, onSettled]);
	useEffect(
		() =>
			client.on("sync.progress", ({ kind, read, done }) => {
				if (EXPORTS.includes(kind)) return;
				setReading(({ [kind]: _, ...others }) =>
					done ? others : { ...others, [kind]: read },
				);
			}),
		[client],
	);
	if (!data)
		return failed ? (
			<Notice onRetry={retry}>Couldn't load your sources.</Notice>
		) : (
			<Notice>Loading…</Notice>
		);
	// An export is brought in by hand, so it has a row of its own below.
	const synced = data.sources.filter(({ kind }) => !EXPORTS.includes(kind));
	const taken =
		importing.phase !== "idle" || (!!importing.preview && !importing.result);
	return (
		<>
			<section aria-labelledby="syncs">
				<h2 id="syncs" className="label px-0! pt-0!">
					Syncs by itself
				</h2>
				<p className="caption mb-2">
					Enabled sources check for changes while Scrubjay runs. Use Sync now
					when you want to check immediately.
				</p>
				{synced.length === 0 && <Notice>No sources yet.</Notice>}
				<ul className="-mx-3.5">
					{synced.map((source) => (
						<SourceRow
							key={source.kind}
							client={client}
							source={source}
							read={reading[source.kind]}
							newToday={
								currentDay ? (byKind.get(source.kind)?.newToday ?? 0) : 0
							}
							now={now}
						/>
					))}
				</ul>
			</section>
			<section aria-labelledby="imports">
				<h2 id="imports" className="label px-0!">
					Imported by you
				</h2>
				<p className="caption mb-2">
					Use an export to bring your history when setting up Scrubjay or
					switching chat apps.
				</p>
				<ul className="-mx-3.5">
					{EXPORTS.map((kind) => {
						const stats = byKind.get(kind);
						return (
							<li key={kind} className="list-row">
								{/* Where the others have their dot, so the names line up. */}
								<span aria-hidden="true" className="size-1.5 shrink-0" />
								<span className="min-w-0 flex-1">
									{SOURCE_NAMES[kind]}
									<span className="block text-[12px] text-secondary">
										{stats ? (
											<>
												Chats up to{" "}
												{new Date(stats.newestAt).toLocaleDateString(
													undefined,
													{ day: "numeric", month: "short", year: "numeric" },
												)}
												{" · "}Data received {ago(stats.lastArrivedAt, now)}
												{currentDay &&
													stats.newToday > 0 &&
													` · ${stats.newToday} new today`}
											</>
										) : (
											"From a ZIP export"
										)}
									</span>
								</span>
								<button
									type="button"
									className="button button-ghost icon-button"
									aria-label={`Import a ${SOURCE_NAMES[kind]} export`}
									title="Choose the ZIPs to import"
									disabled={taken}
									onClick={importing.choose}
								>
									<ImportIcon />
								</button>
								<span aria-hidden="true" className="w-7" />
							</li>
						);
					})}
				</ul>
				{summary.failed && (
					<Notice onRetry={summary.retry}>Couldn't load source totals.</Notice>
				)}
				<ImportExport of={importing} />
			</section>
		</>
	);
}

function SourceRow({
	client,
	source: { kind, paused, lastError, lastSyncedAt },
	read,
	now,
	newToday,
}: {
	client: Client;
	source: Source;
	read: number | undefined;
	newToday: number;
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
	const act = paused ? "Resume" : lastError ? "Try again" : "Sync now";
	return (
		<li className="list-row">
			<span
				aria-hidden="true"
				className={`size-1.5 shrink-0 rounded-full ${
					problem
						? "bg-(--speaker-5)"
						: paused || !lastSyncedAt
							? "bg-tertiary"
							: "bg-success"
				}`}
			/>
			<span className="min-w-0 flex-1">
				<span>{SOURCE_NAMES[kind]}</span>
				<span
					className={`selectable block text-[12px] ${problem ? "text-danger-text" : "text-secondary"}`}
				>
					{state}
					{newToday > 0 && ` · ${newToday} new today`}
				</span>
			</span>
			<button
				type="button"
				className="button button-ghost icon-button"
				aria-label={`${act}: ${SOURCE_NAMES[kind]}`}
				title={act}
				disabled={action.busy || read !== undefined}
				onClick={() =>
					action.run(() =>
						paused
							? client.call("sources.pause", { kind, paused: false })
							: client.call("sources.sync", { kind }),
					)
				}
			>
				<SyncIcon />
			</button>
			{!paused && (
				<Menu
					label={`More: ${SOURCE_NAMES[kind]}`}
					disabled={pausing.busy}
					items={[
						{
							label: "Pause",
							onSelect: () =>
								pausing.run(() =>
									client.call("sources.pause", { kind, paused: true }),
								),
						},
					]}
				/>
			)}
			{/* Keeps the icons on one edge where there is no menu. */}
			{paused && <span aria-hidden="true" className="w-7" />}
		</li>
	);
}
