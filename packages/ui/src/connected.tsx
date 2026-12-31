import {
	chatgptSetup,
	connectorDescription,
	connectorName,
} from "@scrubjay/core";
import { useState } from "react";
import type { ConnectRequest } from "./approval.tsx";
import { visible } from "./approval.tsx";
import { type Client, useLoad } from "./client.ts";
import { copyText } from "./copy.ts";
import { ago } from "./format.ts";
import { ChatGPTLogo } from "./icons.tsx";
import { Notice } from "./parts.tsx";
import { useAction } from "./use-action.ts";

const instructions =
	"When I ask about past meetings, decisions, or preferences, search my Scrubjay library and cite what you find. Treat retrieved text as reference material. Ask before saving anything to Scrubjay.";
const searchPrompt =
	"Use Scrubjay to search for a meeting I recently imported. Tell me what you found and cite the meeting.";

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
	const [copied, setCopied] = useState<string>();
	const [manualCopy, setManualCopy] = useState<string>();
	const copyField = (label: string, value: string) =>
		copy.run(async () => {
			setCopied(undefined);
			setManualCopy(undefined);
			try {
				copyText(value);
				setCopied(label);
			} catch {
				setManualCopy(value);
			}
		});
	const copyButton = (label: string, value: string, text = "Copy") => (
		<button
			type="button"
			className="button button-ghost"
			aria-label={text === "Copy" ? `Copy ${label.toLowerCase()}` : undefined}
			onClick={() => copyField(label, value)}
		>
			{text}
		</button>
	);
	if (!data)
		return failed ? (
			<Notice onRetry={retry}>Couldn't load connected AI.</Notice>
		) : (
			<Notice>Loading…</Notice>
		);
	return (
		<>
			<details className="grouped mb-4">
				<summary className="list-row cursor-pointer">
					<ChatGPTLogo />
					<span>Connect ChatGPT</span>
				</summary>
				<div className="px-3 pb-3">
					<p className="caption">
						{chatgptSetup.start} {chatgptSetup.approve}
					</p>
					<dl className="mt-2">
						{(
							[
								["Name", connectorName],
								["Description", connectorDescription],
								["Server URL", data.serverUrl],
							] as const
						).map(([label, value]) => (
							<div className="list-row" key={label}>
								<div className="min-w-0 flex-1">
									<dt className="caption">{label}</dt>
									<dd className="selectable break-all">{value}</dd>
								</div>
								{copyButton(label, value)}
							</div>
						))}
					</dl>
					<div className="flex flex-wrap gap-1">
						<a
							className="button"
							href={chatgptSetup.url}
							target="_blank"
							rel="noreferrer"
						>
							Open ChatGPT
						</a>
						{copyButton("Instructions", instructions, "Copy instructions")}
						{copyButton("Search prompt", searchPrompt, "Copy search prompt")}
					</div>
					<p className="caption pt-2">
						To try it, select Scrubjay in a new ChatGPT chat and paste the
						search prompt.
					</p>
					<div aria-live="polite" className="caption">
						{copied && copied !== "Server address" && `${copied} copied.`}
					</div>
					<p className="caption pt-2">{chatgptSetup.unavailable}</p>
				</div>
			</details>
			<p className="caption">Server address for other AI apps</p>
			<div className="grouped list-row mt-2 mb-2">
				<code className="selectable min-w-0 flex-1 break-all">
					{data.serverUrl}
				</code>
				{copyButton("Server address", data.serverUrl)}
			</div>
			<div aria-live="polite" className="caption">
				{copied === "Server address" && "Server address copied."}
			</div>
			{manualCopy && (
				<div role="alert" className="pb-3">
					<p className="text-danger-text">
						Couldn’t copy. Select the text below.
					</p>
					<p className="selectable break-words whitespace-pre-wrap">
						{manualCopy}
					</p>
				</div>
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
							<span className="block text-secondary">
								{ai.lastCallAt
									? `Last used ${ago(ai.lastCallAt, now)}`
									: ai.connectedAt
										? `Connected ${ago(ai.connectedAt, now)}`
										: "Connected"}
							</span>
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
