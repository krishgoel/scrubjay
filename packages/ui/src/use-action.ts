import { useState } from "react";

/** One button's work: whether it is running, and what to say if it failed. */
export function useAction() {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	const run = (work: () => Promise<unknown>) => {
		setBusy(true);
		setError(undefined);
		work()
			.catch((error: Error) => setError(error.message))
			.finally(() => setBusy(false));
	};
	const reset = () => setError(undefined);
	return { busy, failed: error !== undefined, error, run, reset };
}
