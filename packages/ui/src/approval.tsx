import type { DesktopEvent } from "@scrubjay/core";
import { useEffect, useRef, useState } from "react";
import type { Client } from "./client.ts";
import { useAction } from "./use-action.ts";

export type ConnectRequest = DesktopEvent<"connect.requested">;

const MAX_NAME = 60;

/**
 * A client's own name for itself, made safe to set in a sentence: nothing invisible,
 * no runs of space or stacked marks, and too short to push anything off the sheet.
 */
export function visible(name: string) {
	const clean = name
		.replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu, "")
		.replace(/\s+/g, " ")
		.replace(/\p{Cc}/gu, "")
		.replace(/(\p{M}{2})\p{M}+/gu, "$1")
		.trim();
	const characters = [...clean];
	if (characters.length > MAX_NAME)
		return `${characters.slice(0, MAX_NAME).join("")}…`;
	return clean || "Unnamed app";
}

/** Addresses that run or read something here, which no AI needs to be sent to. */
const REFUSED = ["javascript:", "data:", "file:", "vbscript:", "blob:"];
const THIS_MAC = ["localhost", "127.0.0.1", "[::1]"];

/** Where approving leads. Only a web address has a host that means what it says. */
function destination({ protocol, host, hostname }: URL) {
	if (protocol === "https:") return { name: host };
	if (protocol !== "http:")
		return { name: `an app on this Mac that opens ${protocol} links` };
	if (THIS_MAC.includes(hostname)) return { name: host };
	return { name: host, warning: "This connection is not encrypted." };
}

export function ApprovalContent({
	request,
	busy,
	failed,
	settling = false,
	another = false,
	onDecide,
}: {
	request: ConnectRequest;
	busy: boolean;
	failed: boolean;
	/** The sheet has only just appeared, perhaps under a click already on its way. */
	settling?: boolean;
	another?: boolean;
	onDecide: (approve: boolean) => void;
}) {
	// Parsing turns look-alike letters in a host into punycode.
	const to = new URL(request.redirectTo);
	const refused = REFUSED.includes(to.protocol);
	const { name, warning } = destination(to);
	const button = (label: string, approve: boolean) => (
		<button
			type="button"
			className={`button ${approve ? "button-primary" : ""}`}
			disabled={busy || (approve && settling)}
			onClick={() => onDecide(approve)}
		>
			{label}
		</button>
	);
	return (
		<>
			<h2 id="approval" className="break-words font-semibold text-[17px]">
				Let “<bdi>{visible(request.clientName)}</bdi>” use Scrubjay?
			</h2>
			<p className="pt-2 text-secondary">
				It will be able to read and write your meetings, chats, notes and
				memories. The name is what it calls itself.
			</p>
			<p className="pt-3">
				{refused ? (
					"This address can't be used. Deny it."
				) : (
					<>
						Approving sends you to{" "}
						<strong className="selectable break-all font-medium">{name}</strong>
					</>
				)}
			</p>
			{warning && <p className="text-danger-text">{warning}</p>}
			<p className="selectable mt-1 max-h-24 overflow-y-auto break-all rounded-lg bg-surface p-2 font-mono text-[12px]">
				{to.href}
			</p>
			{another && (
				<p className="pt-2 text-danger-text">
					Another request is waiting. Check this is the one you started.
				</p>
			)}
			{failed && (
				<p role="alert" className="pt-2 text-danger-text">
					That didn't work. Try again, or deny.
				</p>
			)}
			<div className="flex justify-end gap-2 pt-4">
				{button("Deny", false)}
				{!refused && button("Approve", true)}
			</div>
		</>
	);
}

/** A modal sheet. Escape closes it and leaves the request waiting. */
export function ApprovalSheet({
	client,
	request,
	another,
	onClose,
}: {
	client: Client;
	request: ConnectRequest;
	another: boolean;
	onClose: () => void;
}) {
	const dialog = useRef<HTMLDialogElement>(null);
	const action = useAction();
	const [settling, setSettling] = useState(true);
	useEffect(() => {
		const timer = setTimeout(() => setSettling(false), 500);
		return () => clearTimeout(timer);
	}, []);
	// Answered or expired elsewhere: there is nothing left to decide. A request can
	// go while it waits its turn, so it is checked on opening too.
	useEffect(() => {
		let gone = false;
		const check = () =>
			void client.call("connect.list", {}).then(
				({ requests }) => {
					if (gone) return;
					if (!requests.some((r) => r.requestId === request.requestId))
						dialog.current?.close();
				},
				() => {},
			);
		check();
		const off = client.on("data.changed", check);
		return () => {
			gone = true;
			off();
		};
	}, [client, request.requestId]);
	useEffect(() => {
		dialog.current?.showModal();
		// The sheet itself takes focus, so Enter presses neither button.
		dialog.current?.focus();
	}, []);
	return (
		<dialog
			ref={dialog}
			tabIndex={-1}
			aria-labelledby="approval"
			// It takes focus only to keep it off the buttons, so no ring.
			className="sheet m-auto w-[28rem] rounded-xl p-5 text-foreground outline-none!"
			onClose={onClose}
			onCancel={(event) => {
				if (action.busy) event.preventDefault();
			}}
		>
			<ApprovalContent
				request={request}
				busy={action.busy}
				failed={action.failed}
				settling={settling}
				another={another}
				onDecide={(approve) =>
					action.run(async () => {
						await client.call(approve ? "connect.approve" : "connect.deny", {
							requestId: request.requestId,
						});
						dialog.current?.close();
					})
				}
			/>
		</dialog>
	);
}
