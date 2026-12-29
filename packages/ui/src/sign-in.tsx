import { useRef, useState } from "react";
import { type Client, useLoad } from "./client.ts";
import { ChatGPTLogo } from "./icons.tsx";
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
			className="flex flex-col gap-2"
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

/** The button, or what has taken its place. Each state is as tall, so nothing moves. */
export function SignInAction({
	state,
	onSignIn,
	onCancel,
}: {
	state: State;
	onSignIn: () => void;
	onCancel: () => void;
}) {
	return (
		<>
			<div className="flex h-10 items-center gap-2">
				<span role="status" className="text-secondary empty:sr-only">
					{state === "waiting" && "Waiting for your browser…"}
				</span>
				{state === "waiting" ? (
					<button
						type="button"
						className="button button-ghost"
						onClick={onCancel}
					>
						Cancel
					</button>
				) : (
					<button
						type="button"
						data-oai-siwc-button
						className="flex h-10 items-center gap-2 rounded-lg bg-black px-4 text-[14px] text-white dark:bg-white dark:text-black"
						onClick={onSignIn}
					>
						<ChatGPTLogo />
						Continue with ChatGPT
					</button>
				)}
			</div>
			{typeof state === "object" && (
				// It may hold ids to copy.
				<p
					role="alert"
					className="selectable wrap-anywhere pt-3 text-danger-text"
				>
					{state.error}
				</p>
			)}
		</>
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
				<div className="flex w-full max-w-[320px] flex-col">
					<h1 className="title">Scrubjay</h1>
					<p className="pt-1 pb-6 text-secondary">
						Your meetings and AI chats, in one place you own.
					</p>
					{server.data?.from === null ? (
						<ProjectForm client={client} onSaved={server.retry} />
					) : (
						<>
							<SignInAction
								state={state}
								onSignIn={signIn}
								onCancel={() => {
									attempt.current += 1;
									setState("idle");
									void client.call("auth.cancel", {}).catch(() => {});
								}}
							/>
							{server.data?.from === "owner" && (
								<p className="caption pt-4">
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
