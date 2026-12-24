// A screen asks for the next page once. If that ask is lost, older items never load.
import { expect, test } from "bun:test";
import { type Page, type PagerState, pager } from "./pages.ts";

/** Lists answered by hand, so a test chooses what arrives while what else runs. */
function setUp() {
	const waiting: {
		cursor: string | undefined;
		answer: (page: Page<string>) => void;
	}[] = [];
	let shown: PagerState<string> | undefined;
	const pages = pager<string>(
		(cursor) =>
			new Promise((answer) => {
				waiting.push({ cursor, answer });
			}),
		(state) => {
			shown = state;
		},
	);
	const answer = async (cursor: string | undefined) => {
		await Bun.sleep(0);
		const next = waiting.shift();
		expect(next?.cursor).toBe(cursor);
		next?.answer(
			cursor
				? { items: ["older"], nextCursor: null }
				: { items: ["new"], nextCursor: "2" },
		);
		await Bun.sleep(0);
	};
	const first = async () => {
		void pages.refresh();
		await answer(undefined);
	};
	return { pages, answer, first, items: () => shown?.items };
}

test("more asked for during a refresh is read after it", async () => {
	const { pages, answer, first, items } = setUp();
	await first();
	void pages.refresh();
	void pages.more();
	await answer(undefined);
	await answer("2");
	expect(items()).toEqual(["new", "older"]);
});

test("a refresh that overtakes a next page does not lose it", async () => {
	const { pages, answer, first, items } = setUp();
	await first();
	void pages.more();
	void pages.refresh();
	// The overtaken request answers first, and is ignored.
	await answer("2");
	await answer(undefined);
	await answer("2");
	expect(items()).toEqual(["new", "older"]);
});
