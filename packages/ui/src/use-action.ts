import { useState } from "react";

/** One button's work: whether it is running, and what to say if it failed. */
export function useAction() {
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	const run = (work: () => Promise<unknown>) => {
		setBusy(true);
		setFailed(false);
		work()
			.catch(() => setFailed(true))
			.finally(() => setBusy(false));
	};
	return { busy, failed, run };
}
