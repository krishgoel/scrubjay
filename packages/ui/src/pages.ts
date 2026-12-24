import { useCallback, useEffect, useRef, useState } from "react";
import type { Client } from "./client.ts";

export interface Page<T> {
	items: T[];
	nextCursor: string | null;
}

export interface PagerState<T> {
	items: T[];
	nextCursor: string | null;
	failed: boolean;
	/** The failed request was for more, not a fresh read. */
	extending?: boolean;
}

/** The paging behind `usePages`, apart from React. */
export function pager<T>(
	load: (cursor: string | undefined) => Promise<Page<T>>,
	show: (state: PagerState<T>) => void,
) {
	let latest: PagerState<T> | undefined;
	let turn = 0;
	let busy: "fresh" | "more" | null = null;
	/** A next page was asked for and hasn't been read. */
	let owed = false;

	const run = async (extend: boolean) => {
		const old = latest;
		if (extend && busy) {
			// The page being read already answers a second ask for more.
			owed ||= busy === "fresh";
			return;
		}
		if (extend && !old?.nextCursor) return;
		// A fresh read throws away the next page still on its way.
		if (!extend) owed ||= busy === "more";
		const mine = ++turn;
		busy = extend ? "more" : "fresh";
		let items = extend && old ? old.items : [];
		let cursor = (extend && old?.nextCursor) || undefined;
		const want = extend ? items.length + 1 : (old?.items.length ?? 0);
		let result: PagerState<T>;
		try {
			do {
				const page = await load(cursor);
				items = items.concat(page.items);
				cursor = page.nextCursor ?? undefined;
			} while (cursor && items.length < want);
			result = { items, nextCursor: cursor ?? null, failed: false };
		} catch {
			const kept = old ?? { items: [], nextCursor: null };
			result = { ...kept, failed: true, extending: extend };
		}
		if (mine !== turn) return;
		busy = null;
		latest = result;
		show(result);
		if (owed && !result.failed) {
			owed = false;
			void run(true);
		}
	};

	return {
		/** Reads again, up to the length already shown. */
		refresh: () => run(false),
		more: () => run(true),
		retry: () => run(!!latest?.extending),
	};
}

/**
 * A cursor-paged list that grows with `more`. When data changes it is read again up to
 * the length already shown, so the reader keeps their place. `load` must be stable.
 */
export function usePages<T>(
	client: Client,
	load: (client: Client, cursor: string | undefined) => Promise<Page<T>>,
) {
	const [state, setState] = useState<PagerState<T> & { load: typeof load }>();
	const held = useRef<ReturnType<typeof pager<T>>>(null);

	useEffect(() => {
		let gone = false;
		const pages = pager<T>(
			(cursor) => load(client, cursor),
			(next) => {
				if (!gone) setState({ ...next, load });
			},
		);
		held.current = pages;
		void pages.refresh();
		const off = client.on("data.changed", () => void pages.refresh());
		return () => {
			gone = true;
			off();
		};
	}, [client, load]);

	const current = state?.load === load ? state : undefined;
	return {
		items: current?.items,
		hasMore: !!current?.nextCursor,
		failed: !!current?.failed,
		more: useCallback(() => void held.current?.more(), []),
		retry: () => void held.current?.retry(),
	};
}
