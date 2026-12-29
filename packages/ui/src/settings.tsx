import type { DesktopInput } from "@scrubjay/core";
import { useState } from "react";
import { type Client, useLoad } from "./client.ts";
import { Notice } from "./parts.tsx";
import { useAction } from "./use-action.ts";

const loadSettings = (client: Client) => client.call("settings.get", {});
// Apart, so settings still show where nothing can say who is signed in.
const loadAuth = (client: Client) => client.call("auth.state", {});

export function Settings({ client }: { client: Client }) {
	const { data, failed, retry } = useLoad(client, loadSettings);
	const auth = useLoad(client, loadAuth).data;
	const action = useAction();
	/** Why the app said no, in its own words. */
	const [refusal, setRefusal] = useState("");
	/** What the last save left. Nothing but this screen changes settings. */
	const [kept, setKept] = useState<DesktopInput<"settings.save">>();
	if (!data)
		return failed ? (
			<Notice onRetry={retry}>Couldn't load settings.</Notice>
		) : (
			<Notice>Loading…</Notice>
		);
	// A save sends every field, so it must start from what the last one left.
	const settings = kept ?? data;
	// The app only saves straight after a click or a key, so nothing may run first.
	const save = (next: DesktopInput<"settings.save">) => {
		setRefusal("");
		action.run(async () => {
			try {
				setKept(await client.call("settings.save", next));
			} catch (error) {
				setRefusal((error as Error).message);
				// Shows what is really saved.
				setKept(await client.call("settings.get", {}));
				throw error;
			}
		});
	};
	return (
		<>
			<div className="grouped">
				<label className="list-row">
					<span className="flex-1">Open at login</span>
					<input
						type="checkbox"
						checked={settings.openAtLogin}
						disabled={action.busy}
						onChange={(event) =>
							save({ ...settings, openAtLogin: event.target.checked })
						}
					/>
				</label>
				{auth && (
					<div className="list-row">
						<span className="min-w-0 flex-1 truncate">
							{auth.email ?? "Signed in"}
						</span>
						<button
							type="button"
							className="button button-ghost"
							disabled={action.busy}
							onClick={() => action.run(() => client.call("auth.signOut", {}))}
						>
							Sign out
						</button>
					</div>
				)}
			</div>
			{action.failed && (
				<p role="alert" className="pt-2 text-danger-text">
					{refusal || "That didn't work."}
				</p>
			)}
		</>
	);
}
