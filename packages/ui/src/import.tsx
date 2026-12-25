import type { DesktopOutput } from "@scrubjay/core";
import { useEffect, useState } from "react";
import type { Client } from "./client.ts";
import { SOURCE_NAMES } from "./format.ts";

type Preview = NonNullable<DesktopOutput<"sources.chooseImport">["preview"]>;
type State = {
	/** `elsewhere` is an import this window didn't start: it was closed since. */
	phase: "idle" | "reading" | "importing" | "elsewhere";
	preview?: Preview;
	saved?: number;
	result?: DesktopOutput<"sources.importFile">;
	error?: string;
	ended?: boolean;
};

/** Kinds that come from a file, so their progress is this section's. */
export const EXPORTS: string[] = ["chatgpt", "claude", "grok"];
const n = (value: number) => value.toLocaleString("en-US");
const date = (time: string) =>
	new Date(time).toLocaleDateString("en-GB", {
		day: "numeric",
		month: "short",
		year: "numeric",
	});

/** Held by the window, not the Sources page, so leaving the page loses nothing. */
export function useImport(client: Client) {
	const [state, setState] = useState<State>({ phase: "idle" });
	useEffect(
		() =>
			client.on("sync.progress", ({ kind, read, done }) => {
				if (!EXPORTS.includes(kind)) return;
				setState((now) => {
					if (now.phase === "reading") return now;
					if (now.phase === "importing")
						return done ? now : { ...now, saved: read };
					if (!done) return { phase: "elsewhere", saved: read };
					return now.phase === "elsewhere"
						? { phase: "idle", ended: true }
						: now;
				});
			}),
		[client],
	);
	const fail = (error: Error) =>
		setState({ phase: "idle", error: error.message });
	return {
		...state,
		// Each call is made straight from the click: main refuses it otherwise.
		choose() {
			setState({ phase: "reading" });
			client
				.call("sources.chooseImport", {})
				.then(
					({ preview }) =>
						setState({ phase: "idle", ...(preview && { preview }) }),
					fail,
				);
		},
		bring(preview: Preview) {
			setState({ phase: "importing", preview });
			client.call("sources.importFile", { id: preview.id }).then(
				(result) => setState({ phase: "idle", preview, result }),
				(error: Error) => {
					// Saying no to the system's question keeps the preview.
					if (error.message === "Cancelled.")
						setState({ phase: "idle", preview });
					else fail(error);
				},
			);
		},
		/** Drops a preview, or stops what is running. */
		cancel() {
			if (state.phase === "idle") setState({ phase: "idle" });
			client.call("sources.cancelImport", {}).catch(fail);
		},
	};
}

/** Takes focus from a button that has gone, so Tab carries on from here. */
const focus = (element: HTMLElement | null) => {
	if (document.activeElement === document.body) element?.focus();
};

export function ImportExport({ of }: { of: ReturnType<typeof useImport> }) {
	const { phase, preview, saved, result, error, ended } = of;
	const busy = phase !== "idle";
	const stop = (
		<button type="button" className="button" onClick={of.cancel}>
			Stop
		</button>
	);
	return (
		<section className="pt-3">
			<div className="grouped">
				<div className="list-row">
					<span className="min-w-0 flex-1">
						<h2>Import an export</h2>
						<span className="block text-[12px] text-secondary">
							ZIPs from ChatGPT, Claude or Grok
						</span>
					</span>
					<button
						type="button"
						className="button"
						aria-label="Choose ZIPs to import"
						disabled={busy || (!!preview && !result)}
						onClick={of.choose}
					>
						Choose…
					</button>
					{/* A source's menu is here, so the buttons end on one edge. */}
					<span aria-hidden="true" className="button icon-button invisible" />
				</div>
			</div>
			{phase === "reading" && (
				<div
					ref={focus}
					tabIndex={-1}
					className="flex items-center gap-3 outline-none!"
				>
					<p role="status">Reading the file…</p>
					{stop}
				</div>
			)}
			{error && (
				<p role="alert" className="selectable pt-2 text-danger-text">
					{error}
				</p>
			)}
			{ended && (
				<p role="status" className="pt-2">
					The import ended. Its counts can't be shown after the window was
					closed.
				</p>
			)}
			{(preview || phase === "elsewhere") && (
				<div
					ref={focus}
					tabIndex={-1}
					className="selectable grouped mt-2 outline-none! [&>*]:px-3.5 [&>*]:py-2.5"
				>
					{preview && <Holds preview={preview} />}
					{result && (
						<p role="status">
							{n(result.report.added)} added, {n(result.report.updated)}{" "}
							updated, {n(result.report.unchanged)} unchanged,{" "}
							{n(result.report.failed)} failed
							{result.misplaced
								? `, ${n(result.misplaced)} misplaced (long chats saved with messages out of order)`
								: ""}
							.
						</p>
					)}
					{busy && (
						<div className="flex items-center justify-between gap-3">
							<p role="status">
								{saved === undefined
									? "Importing…"
									: preview
										? `${n(saved)} of ${n(preview.chats)} chats saved`
										: `Importing: ${n(saved)} chats saved`}
							</p>
							{stop}
						</div>
					)}
					{preview && !busy && !result && (
						<div className="flex justify-end gap-2">
							<button type="button" className="button" onClick={of.cancel}>
								Cancel
							</button>
							<button
								type="button"
								className="button button-primary"
								disabled={!preview.chats}
								onClick={() => of.bring(preview)}
							>
								Import
							</button>
						</div>
					)}
				</div>
			)}
		</section>
	);
}

/** What the export holds, and everything in it that won't be saved. */
function Holds({ preview }: { preview: Preview }) {
	const { kind, chats, from, to, zips, leftOut, failed } = preview;
	return (
		<div>
			<p>
				{SOURCE_NAMES[kind]}: {n(chats)} {chats === 1 ? "chat" : "chats"}
				{from && to && `, ${date(from)} to ${date(to)}`}
				{zips > 1 && `, in ${n(zips)} ZIPs`}
			</p>
			{[
				{ title: "Could not be read", tallies: failed },
				{ title: "Left out", tallies: leftOut },
			].map(
				({ title, tallies }) =>
					tallies.length > 0 && (
						<div key={title} className="pt-2">
							<h3 className="caption">{title}</h3>
							<ul className="text-secondary">
								{tallies.map(({ reason, count }) => (
									<li key={reason}>
										{n(count)} {reason}
									</li>
								))}
							</ul>
						</div>
					),
			)}
			{!chats && <p className="pt-2">There is nothing to import.</p>}
		</div>
	);
}
