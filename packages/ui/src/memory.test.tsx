import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AppliesWhen } from "./memory.tsx";

test("a memory shows when it applies", () => {
	const html = renderToStaticMarkup(<AppliesWhen text="writing replies" />);
	expect(html).toContain("Applies when: writing replies");
	expect(renderToStaticMarkup(<AppliesWhen text={null} />)).toBe("");
});
