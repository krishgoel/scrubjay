import { type Client, useLoad } from "./client.ts";
import { Notice } from "./parts.tsx";
import { useAction } from "./use-action.ts";

const loadSettings = async (client: Client) => {
	const [settings, auth] = await Promise.all([
		client.call("settings.get", {}),
		client.call("auth.state", {}),
	]);
	return { settings, auth };
};

export function Settings({ client }: { client: Client }) {
	const { data, failed, retry } = useLoad(client, loadSettings);
	const action = useAction();
	if (!data)
		return failed ? (
			<Notice onRetry={retry}>Couldn't load settings.</Notice>
		) : (
			<Notice>Loading…</Notice>
		);
	const { settings, auth } = data;
	return (
		<>
			<div className="grouped">
				<label className="list-row">
					<span className="flex-1">Open at login</span>
					<input
						type="checkbox"
						checked={settings.openAtLogin}
						disabled={action.busy}
						onChange={(event) => {
							const openAtLogin = event.target.checked;
							action.run(async () => {
								await client.call("settings.save", {
									...settings,
									openAtLogin,
								});
								retry();
							});
						}}
					/>
				</label>
				<div className="list-row">
					<span className="min-w-0 flex-1 truncate">
						{auth.email ?? "Signed in"}
					</span>
					<button
						type="button"
						className="button"
						disabled={action.busy}
						onClick={() => action.run(() => client.call("auth.signOut", {}))}
					>
						Sign out
					</button>
				</div>
			</div>
			{action.failed && (
				<p role="alert" className="pt-2 text-danger-text">
					That didn't work.
				</p>
			)}
		</>
	);
}
