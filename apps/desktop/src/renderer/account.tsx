import { useEffect, useState } from "react";

type State = { signedIn: boolean; email: string | null };

const button =
	"mt-4 rounded-md px-3 py-1.5 [-webkit-app-region:no-drag] bg-black text-white dark:bg-white dark:text-black";

export function Account() {
	const [state, setState] = useState<State | null>(null);
	const [waiting, setWaiting] = useState(false);
	const [error, setError] = useState("");

	useEffect(() => {
		const stop = window.scrubjay.on("auth.changed", setState);
		window.scrubjay.call("auth.state", {}).then(setState, () => {});
		return stop;
	}, []);

	async function run(name: "auth.signIn" | "auth.signOut") {
		setError("");
		setWaiting(name === "auth.signIn");
		try {
			await window.scrubjay.call(name, {});
		} catch (failure) {
			setError((failure as Error).message);
		}
		setWaiting(false);
	}

	if (!state) return null;
	return (
		<section>
			{state.signedIn ? (
				<>
					<p className="mt-4">Signed in as {state.email}</p>
					<button
						type="button"
						className={button}
						onClick={() => run("auth.signOut")}
					>
						Sign out
					</button>
				</>
			) : waiting ? (
				<>
					<p className="mt-4">Finish signing in in your browser.</p>
					<button
						type="button"
						className={button}
						onClick={() => window.scrubjay.call("auth.cancel", {})}
					>
						Cancel
					</button>
				</>
			) : (
				<button
					type="button"
					className={button}
					onClick={() => run("auth.signIn")}
				>
					Continue with ChatGPT
				</button>
			)}
			{error && (
				<p role="alert" className="mt-3 select-text">
					{error}
				</p>
			)}
		</section>
	);
}
