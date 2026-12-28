import { useRef, useState } from "react";
import { type Client, useLoad } from "./client.ts";
import { ExternalLink } from "./markdown.tsx";
import { useAction } from "./use-action.ts";

const GUIDE =
	"https://github.com/krishgoel/scrubjay/blob/main/supabase/README.md";
const loadServer = (client: Client) => client.call("server.state", {});

/** Where a build without a project of its own asks for one. */
export function ProjectForm({
	client,
	onSaved,
}: {
	client: Client;
	onSaved: () => void;
}) {
	const [url, setUrl] = useState("");
	const [key, setKey] = useState("");
	const action = useAction();
	return (
		<form
			className="flex flex-col gap-2 pt-5"
			onSubmit={(event) => {
				event.preventDefault();
				// Called straight from the press, which the app asks for.
				action.run(async () => {
					await client.call("server.save", { url, key });
					onSaved();
				});
			}}
		>
			<label className="flex flex-col gap-1">
				<span className="caption">Project address</span>
				<input
					className="field"
					placeholder="https://your-project.supabase.co"
					maxLength={200}
					spellCheck={false}
					value={url}
					onChange={(event) => setUrl(event.target.value)}
				/>
			</label>
			<label className="flex flex-col gap-1">
				<span className="caption">Publishable key</span>
				<input
					className="field"
					placeholder="sb_publishable_your_key"
					maxLength={200}
					spellCheck={false}
					value={key}
					onChange={(event) => setKey(event.target.value)}
				/>
			</label>
			<p className="caption">
				Both are in Supabase, under Project Settings, API.{" "}
				<ExternalLink href={GUIDE}>Make a project</ExternalLink>
			</p>
			<button
				type="submit"
				className="button button-primary mt-2 self-start"
				disabled={action.busy || !url.trim() || !key.trim()}
			>
				Continue
			</button>
			{action.failed && (
				<p role="alert" className="text-danger-text">
					{action.error}
				</p>
			)}
		</form>
	);
}

/** `error` is the failed call's message, which main writes for the person. */
type State = "idle" | "waiting" | { error: string };

export function SignInStatus({
	state,
	onCancel,
}: {
	state: State;
	onCancel: () => void;
}) {
	return (
		<div role="status" className="min-h-16 w-full pt-3">
			{state === "idle" && (
				<p className="text-secondary text-xs">
					Signing in happens in your browser.
				</p>
			)}
			{state === "waiting" && (
				<>
					<p>Finish signing in in your browser.</p>
					<button type="button" className="button mt-2" onClick={onCancel}>
						Cancel
					</button>
				</>
			)}
			{typeof state === "object" && (
				// It may hold ids to copy.
				<p className="selectable wrap-anywhere text-danger-text">
					{state.error}
				</p>
			)}
		</div>
	);
}

/** Shown while signed out. The app swaps it for the window on `auth.changed`. */
export function SignIn({ client }: { client: Client }) {
	const [state, setState] = useState<State>("idle");
	const server = useLoad(client, loadServer);
	const change = useAction();
	// A cancelled attempt can still answer later, and must not touch the next one.
	const attempt = useRef(0);
	const signIn = () => {
		const mine = ++attempt.current;
		const settle = (next: State) => {
			if (mine === attempt.current) setState(next);
		};
		setState("waiting");
		client.call("auth.signIn", {}).then(
			({ signedIn }) => settle(signedIn ? "waiting" : "idle"),
			(error: Error) => settle({ error: error.message }),
		);
	};
	return (
		<main className="flex h-screen flex-col">
			{/* The title bar is hidden, so this strip moves the window. */}
			<div className="drag h-[52px] shrink-0" />
			<div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-8 pb-[52px]">
				<div className="flex w-full max-w-[424px] flex-col rounded-[28px] bg-surface px-8 pt-8 pb-6">
					<h1 className="title">Scrubjay</h1>
					<p className="pt-1 text-secondary">
						Your meetings and AI chats, in one place you own.
					</p>
					{server.data?.from === null ? (
						<ProjectForm client={client} onSaved={server.retry} />
					) : (
						<>
							{/* OpenAI's approved button also carries its logo; add the official asset. */}
							<button
								type="button"
								data-oai-siwc-button
								className="mt-6 h-11 w-full rounded-xl bg-foreground font-medium text-[14px] text-white disabled:opacity-60 dark:text-black"
								disabled={state === "waiting"}
								onClick={signIn}
							>
								Continue with ChatGPT
							</button>
							<SignInStatus
								state={state}
								onCancel={() => {
									attempt.current += 1;
									setState("idle");
									void client.call("auth.cancel", {}).catch(() => {});
								}}
							/>
							{server.data?.from === "owner" && (
								<p className="caption">
									{server.data.host} ·{" "}
									<button
										type="button"
										className="underline"
										disabled={change.busy}
										onClick={() =>
											change.run(async () => {
												await client.call("server.forget", {});
												// That sign-in's late answer is not for the next one.
												attempt.current += 1;
												setState("idle");
												server.retry();
											})
										}
									>
										Use another project
									</button>
								</p>
							)}
							{change.failed && (
								<p role="alert" className="caption text-danger-text">
									{change.error}
								</p>
							)}
						</>
					)}
				</div>
			</div>
		</main>
	);
}
