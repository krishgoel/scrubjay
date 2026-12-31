import { useState } from "react";
import type { ConnectRequest } from "./approval.tsx";
import { visible } from "./approval.tsx";
import { type Client, useLoad } from "./client.ts";
import { copyText } from "./copy.ts";
import { ago } from "./format.ts";
import { Notice } from "./parts.tsx";
import { useAction } from "./use-action.ts";

const loadConnected = async (client: Client) => {
	const [{ serverUrl }, list] = await Promise.all([
		client.call("connect.info", {}),
		client.call("connect.list", {}),
	]);
	return { serverUrl, ...list };
};

export function ConnectedAI({
	client,
	now,
	onReview,
}: {
	client: Client;
	now: Date;
	onReview: (request: ConnectRequest) => void;
}) {
	const { data, failed, retry } = useLoad(client, loadConnected);
	const action = useAction();
	const copy = useAction();
	const [disconnected, setDisconnected] = useState(false);
	const [copied, setCopied] = useState(false);
	if (!data)
		return failed ? (
			<Notice onRetry={retry}>Couldn't load connected AI.</Notice>
		) : (
			<Notice>Loading…</Notice>
		);
	return (
		<>
			<p className="caption">Add this address to an AI to connect it:</p>
			<div className="grouped list-row mt-2 mb-2">
				<code className="selectable min-w-0 flex-1 break-all">
					{data.serverUrl}
				</code>
				<button
					type="button"
					className="button button-ghost"
					onClick={() =>
						// The copy command only works while the click is still being handled.
						copy.run(async () => {
							copyText(data.serverUrl);
							setCopied(true);
						})
					}
				>
					<span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
				</button>
			</div>
			{copy.failed && (
				<p role="alert" className="pb-3 text-danger-text">
					Couldn't copy. Select the address and copy it yourself.
				</p>
			)}
			{action.failed && (
				<p role="alert" className="text-danger-text">
					Couldn't disconnect it.
				</p>
			)}
			{data.requests.length + data.clients.length === 0 && (
				<p className="caption pt-1">No AI is connected yet.</p>
			)}
			<ul
				className={data.requests.length + data.clients.length ? "grouped" : ""}
			>
				{data.requests.map((request) => (
					<li key={request.requestId} className="list-row">
						<span className="min-w-0 flex-1">
							<bdi>{visible(request.clientName)}</bdi>
							<span className="block text-accent-text">Waiting for you</span>
						</span>
						<button
							type="button"
							className="button button-ghost text-accent-text!"
							onClick={() => onReview(request)}
						>
							Review
						</button>
					</li>
				))}
				{data.clients.map((ai) => (
					<li key={ai.clientId} className="list-row">
						<span className="min-w-0 flex-1">
							<bdi>{visible(ai.name)}</bdi>
							{(ai.lastCallAt || ai.connectedAt) && (
								<span className="block text-secondary">
									{ai.lastCallAt
										? `Last used ${ago(ai.lastCallAt, now)}`
										: `Connected ${ago(ai.connectedAt as string, now)}`}
								</span>
							)}
						</span>
						<button
							type="button"
							className="button button-ghost"
							disabled={action.busy}
							onClick={() =>
								action.run(async () => {
									await client.call("connect.revoke", {
										clientId: ai.clientId,
									});
									setDisconnected(true);
								})
							}
						>
							Disconnect
						</button>
					</li>
				))}
			</ul>
			{(disconnected || data.clients.length > 0) && (
				<p role="status" className="caption pt-2">
					{disconnected
						? "Disconnected. Its access has ended."
						: "Disconnecting an AI ends its access at once."}
				</p>
			)}
		</>
	);
}
