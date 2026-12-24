import { useRef, useState } from "react";
import type { Client } from "./client.ts";

/** Shown while signed out. The app swaps it for the window on `auth.changed`. */
export function SignIn({ client }: { client: Client }) {
	const [state, setState] = useState<"idle" | "waiting" | "error">("idle");
	// A cancelled attempt can still answer later, and must not touch the next one.
	const attempt = useRef(0);
	const signIn = () => {
		const mine = ++attempt.current;
		const settle = (next: "idle" | "waiting" | "error") => {
			if (mine === attempt.current) setState(next);
		};
		setState("waiting");
		client.call("auth.signIn", {}).then(
			({ signedIn }) => settle(signedIn ? "waiting" : "idle"),
			() => settle("error"),
		);
	};
	return (
		<main className="flex h-screen flex-col">
			{/* The title bar is hidden, so this strip moves the window. */}
			<div className="drag h-[52px] shrink-0" />
			<div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-8 pb-[52px]">
				<div className="flex w-full max-w-[424px] flex-col items-center rounded-[28px] bg-surface px-8 pt-8 pb-6 text-center">
					<h1 className="font-bold text-[26px] tracking-tight">Scrubjay</h1>
					<p className="pt-1 text-secondary">
						Your meetings and AI chats, in one place you own.
					</p>
					{/* OpenAI's approved button also carries its logo; add the official asset. */}
					<button
						type="button"
						data-oai-siwc-button
						className="mt-6 h-11 w-full rounded-xl bg-foreground font-semibold text-[14px] text-white disabled:opacity-60 dark:text-black"
						disabled={state === "waiting"}
						onClick={signIn}
					>
						Continue with ChatGPT
					</button>
					<div role="status" className="min-h-16 pt-3">
						{state === "idle" && (
							<p className="text-secondary text-xs">
								Signing in happens in your browser.
							</p>
						)}
						{state === "waiting" && (
							<>
								<p>Finish signing in in your browser.</p>
								<button
									type="button"
									className="button mt-2"
									onClick={() => {
										attempt.current += 1;
										setState("idle");
										void client.call("auth.cancel", {}).catch(() => {});
									}}
								>
									Cancel
								</button>
							</>
						)}
						{state === "error" && (
							<p className="text-danger-text">
								Sign-in didn't finish. Check your connection and try again.
							</p>
						)}
					</div>
				</div>
			</div>
		</main>
	);
}
