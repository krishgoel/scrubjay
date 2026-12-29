// The bar's own two rules: kinds stay together, and typed words are marked
// without reading them as a pattern.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { byKind, tint } from "./search-bar.tsx";

test("results are grouped memory, meetings, chats, each in its own order", () => {
	const hit = (
		type: "memory" | "note" | "meeting" | "conversation",
		id: string,
	) => ({ type, id }) as unknown as Parameters<typeof byKind>[0][number];
	const sorted = byKind([
		hit("conversation", "c"),
		hit("note", "n"),
		hit("meeting", "m"),
		hit("memory", "f"),
	]);
	expect(sorted.map((result) => result.id as string)).toEqual([
		"n",
		"f",
		"m",
		"c",
	]);
});

test("typed words are marked, whatever signs they hold", () => {
	const html = renderToStaticMarkup(
		<p>{tint("A (draft) Plan", "(draft) plan")}</p>,
	);
	expect(html.match(/<mark[^>]*>[^<]*<\/mark>/g)).toHaveLength(2);
	expect(html.replace(/<[^>]*>/g, "")).toBe("A (draft) Plan");
});
