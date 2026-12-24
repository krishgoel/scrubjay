import { useState } from "react";
import type { Client } from "./client.ts";

/** Shown while signed out. The app swaps it for the window on `auth.changed`. */
export function SignIn({ client }: { client: Client }) {
	const [state, setState] = useState<"idle" | "waiting" | "error">("idle");
	const signIn = () => {
		setState("waiting");
		client.call("auth.signIn", {}).then(
			({ signedIn }) => setState(signedIn ? "waiting" : "idle"),
			() => setState((old) => (old === "waiting" ? "error" : old)),
		);
	};
	return (
		<main className="flex h-full flex-col items-center justify-center gap-4 px-8 text-center">
			<h1 className="font-bold text-3xl">Scrubjay</h1>
			<p className="max-w-sm text-secondary">
				Your meetings and AI chats, in one place you own.
			</p>
			{/* OpenAI's approved button also carries its logo; add the official asset. */}
			<button
				type="button"
				data-oai-siwc-button
				className="mt-4 min-h-10 rounded-full bg-foreground px-6 font-semibold text-[14px] text-background disabled:opacity-60"
				disabled={state === "waiting"}
				onClick={signIn}
			>
				Continue with ChatGPT
			</button>
			<div role="status" className="min-h-16">
				{state === "waiting" && (
					<>
						<p>Finish signing in in your browser.</p>
						<button
							type="button"
							className="button mt-2"
							onClick={() => {
								setState("idle");
								void client.call("auth.cancel", {}).catch(() => {});
							}}
						>
							Cancel
						</button>
					</>
				)}
				{state === "error" && (
					<p className="text-danger">
						Sign-in didn't finish. Check your connection and try again.
					</p>
				)}
			</div>
		</main>
	);
}
