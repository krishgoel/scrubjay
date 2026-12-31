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
	google = false,
	onSignIn,
	onCancel,
}: {
	state: State;
	google?: boolean;
	onSignIn: () => void;
	onCancel: () => void;
}) {
	return (
		<>
			<div className="flex min-h-11 items-center justify-center gap-2">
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
						data-oai-siwc-button={google ? undefined : true}
						className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-foreground px-4 text-sm font-medium text-on-foreground transition-opacity hover:opacity-90"
						onClick={onSignIn}
					>
						{!google && <ChatGPTLogo />}
						{google ? "Continue with Google" : "Continue with ChatGPT"}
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
export function SignIn({ client, icon }: { client: Client; icon?: string }) {
	const [state, setState] = useState<State>("idle");
	const server = useLoad(client, loadServer);
	const change = useAction();
	// A cancelled attempt can still answer later, and must not touch the next one.
	const attempt = useRef(0);
	const signIn = (provider?: "openai") => {
		const mine = ++attempt.current;
		const settle = (next: State) => {
			if (mine === attempt.current) setState(next);
		};
		setState("waiting");
		client.call("auth.signIn", provider ? { provider } : {}).then(
			({ signedIn }) => settle(signedIn ? "waiting" : "idle"),
			(error: Error) => settle({ error: error.message }),
		);
	};
	return (
		<main className="flex h-screen flex-col bg-[light-dark(#f7f8f5,#202322)]">
			{/* The title bar is hidden, so this strip moves the window. */}
			<div className="drag h-[52px] shrink-0" />
			<div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-8 pb-[52px]">
				<div className="flex w-full max-w-[320px] flex-col">
					<header className="mb-6 text-center">
						{icon && <img className="mx-auto mb-3 size-14" src={icon} alt="" />}
						<h1 className="text-3xl font-semibold tracking-tight">Scrubjay</h1>
						<p className="mx-auto mt-2 max-w-[24ch] text-sm leading-5 text-secondary">
							Your meetings, AI chats, and notes in one place.
						</p>
					</header>
					{server.failed ? (
						<button type="button" className="button" onClick={server.retry}>
							Couldn’t check sign-in. Try again
						</button>
					) : !server.data ? (
						<p role="status" className="caption">
							Loading sign-in…
						</p>
					) : server.data.from === null ? (
						<ProjectForm client={client} onSaved={server.retry} />
					) : (
						<>
							<SignInAction
								state={state}
								google={!!server.data?.google}
								onSignIn={() => signIn()}
								onCancel={() => {
									attempt.current += 1;
									setState("idle");
									void client.call("auth.cancel", {}).catch(() => {});
								}}
							/>
							{server.data?.google && state !== "waiting" && (
								<button
									type="button"
									className="button button-ghost mt-2 w-full justify-center"
									onClick={() => signIn("openai")}
								>
									Sign in to an existing ChatGPT account
								</button>
							)}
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
