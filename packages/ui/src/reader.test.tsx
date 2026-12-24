// What was learned from a meeting must not all look approved.
import { expect, test } from "bun:test";
import type { Memory } from "@scrubjay/core";
import { renderToStaticMarkup } from "react-dom/server";
import { LinkedMemories } from "./reader.tsx";

const render = (status: Memory["status"]) =>
	renderToStaticMarkup(
		<LinkedMemories
			memories={[
				{ id: "mem_000000000001", statement: "Invented", status } as Memory,
			]}
			onOpen={() => {}}
		/>,
	);

test("a memory beside a meeting says when it isn't approved", () => {
	expect(render("proposed")).toContain("New");
	expect(render("withdrawn")).toContain("Withdrawn");
	expect(render("active")).not.toMatch(/New|Withdrawn|Replaced/);
});
