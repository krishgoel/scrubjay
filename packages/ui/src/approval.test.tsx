// Anyone can register an AI client under any name. The sheet must not let one
// hide where the user is being sent, or get approved by a stray key press.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ApprovalContent } from "./approval.tsx";

const render = (clientName: string, redirectTo: string) =>
	renderToStaticMarkup(
		<ApprovalContent
			request={{ requestId: "r1", clientName, redirectTo }}
			busy={false}
			failed={false}
			onDecide={() => {}}
		/>,
	);

test("shows where the user is really sent", () => {
	expect(render("Claude", "https://claude.ai@evil.example/cb")).toContain(
		">evil.example<",
	);
	// A look-alike letter shows as punycode.
	expect(render("Claude", "https://clаude.ai/cb")).not.toContain("clаude");
	expect(render("Editor", "cursor://anysphere/cb?x=1")).toContain(
		"cursor://anysphere/cb?x=1",
	);
});

test("a client's name cannot run or reorder the text around it", () => {
	const html = render('<img src=x>"\u202Eial.example', "https://a.example/cb");
	expect(html).not.toContain("<img");
	expect(html).not.toContain("\u202E");
});

test("Approve never has focus by default", () => {
	const html = render("Claude", "https://a.example/cb");
	expect(html).not.toMatch(/<button[^>]*autofocus[^>]*>Approve/i);
	expect(html.indexOf(">Deny<")).toBeLessThan(html.indexOf(">Approve<"));
});
