import type { DesktopEvent } from "@scrubjay/core";
import { useEffect, useRef } from "react";
import type { Client } from "./client.ts";
import { useAction } from "./use-action.ts";

export type ConnectRequest = DesktopEvent<"connect.requested">;

/** Invisible characters can reorder or hide the text around a name. */
export const visible = (name: string) => name.replace(/\p{Cf}/gu, "");

export function ApprovalContent({
	request,
	busy,
	failed,
	onDecide,
}: {
	request: ConnectRequest;
	busy: boolean;
	failed: boolean;
	onDecide: (approve: boolean) => void;
}) {
	// Parsing turns look-alike letters in a host into punycode.
	const to = new URL(request.redirectTo);
	const button = (label: string, approve: boolean) => (
		<button
			type="button"
			className={`button ${approve ? "button-primary" : ""}`}
			disabled={busy}
			onClick={() => onDecide(approve)}
		>
			{label}
		</button>
	);
	return (
		<>
			<h2 id="approval" className="font-semibold text-[17px]">
				Let <bdi>{visible(request.clientName)}</bdi> use Scrubjay?
			</h2>
			<p className="pt-2 text-secondary">
				It will be able to read and write your meetings, chats, notes and
				memories. The name is what it calls itself.
			</p>
			<p className="pt-3">
				Approving sends you to{" "}
				<strong className="selectable">{to.host || to.protocol}</strong>
			</p>
			<p className="selectable mt-1 break-all rounded-lg bg-surface p-2 font-mono text-[12px]">
				{to.href}
			</p>
			{failed && (
				<p role="alert" className="pt-2 text-danger">
					That didn't work. Try again, or deny.
				</p>
			)}
			<div className="flex justify-end gap-2 pt-4">
				{button("Deny", false)}
				{button("Approve", true)}
			</div>
		</>
	);
}

/** A modal sheet. Escape closes it and leaves the request waiting. */
export function ApprovalSheet({
	client,
	request,
	onClose,
}: {
	client: Client;
	request: ConnectRequest;
	onClose: () => void;
}) {
	const dialog = useRef<HTMLDialogElement>(null);
	const action = useAction();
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
			className="m-auto w-[28rem] rounded-xl border border-line bg-background p-5 text-foreground shadow-2xl backdrop:bg-black/30"
			onClose={onClose}
		>
			<ApprovalContent
				request={request}
				busy={action.busy}
				failed={action.failed}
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
