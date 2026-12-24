import { useCallback, useEffect, useRef, useState } from "react";
import type { Client } from "./client.ts";

export interface Page<T> {
	items: T[];
	nextCursor: string | null;
}

/**
 * A cursor-paged list that grows with `more`. When data changes it is read again up to
 * the length already shown, so the reader keeps their place. `load` must be stable.
 */
export function usePages<T>(
	client: Client,
	load: (client: Client, cursor: string | undefined) => Promise<Page<T>>,
) {
	type State = Page<T> & {
		load: typeof load;
		failed: boolean;
		/** The failed request was for more, not a fresh read. */
		extending?: boolean;
	};
	const [state, setState] = useState<State>();
	const latest = useRef<State>(undefined);
	const turn = useRef(0);
	const busy = useRef(false);

	const run = useCallback(
		async (extend: boolean) => {
			const old = latest.current?.load === load ? latest.current : undefined;
			if (extend && (busy.current || !old?.nextCursor)) return;
			const mine = ++turn.current;
			busy.current = true;
			let items = extend && old ? old.items : [];
			let cursor = (extend && old?.nextCursor) || undefined;
			const want = extend ? items.length + 1 : (old?.items.length ?? 0);
			let result: State;
			try {
				do {
					const page = await load(client, cursor);
					items = items.concat(page.items);
					cursor = page.nextCursor ?? undefined;
				} while (cursor && items.length < want);
				result = { load, items, nextCursor: cursor ?? null, failed: false };
			} catch {
				const kept = old ?? { items: [], nextCursor: null };
				result = { ...kept, load, failed: true, extending: extend };
			}
			if (mine !== turn.current) return;
			busy.current = false;
			latest.current = result;
			setState(result);
		},
		[client, load],
	);

	useEffect(() => {
		void run(false);
		return client.on("data.changed", () => void run(false));
	}, [client, run]);

	const current = state?.load === load ? state : undefined;
	return {
		items: current?.items,
		hasMore: !!current?.nextCursor,
		failed: !!current?.failed,
		more: useCallback(() => void run(true), [run]),
		retry: () => void run(!!latest.current?.extending),
	};
}
