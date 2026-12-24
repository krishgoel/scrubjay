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

// Only the web has a host that can be trusted to mean what it says.
test.each([
	"evilapp://claude.ai/cb",
	"file://claude.ai/etc/passwd",
	"javascript://claude.ai/%0Aalert(1)",
])("no trusted-looking destination for %s", (address) => {
	expect(render("Claude", address)).not.toContain(">claude.ai<");
});

test.each(["javascript:alert(1)", "data:text/html,hi", "file:///etc/passwd"])(
	"cannot be approved: %s",
	(address) => {
		expect(render("Claude", address)).not.toContain(">Approve<");
	},
);

test("an unencrypted address elsewhere says so", () => {
	expect(render("A", "http://a.example/cb")).toContain("not encrypted");
	expect(render("A", "http://127.0.0.1:4000/cb")).not.toContain(
		"not encrypted",
	);
});

test("a long host wraps, so its real end stays in view", () => {
	const html = render("A", `https://claude.ai.${"a".repeat(60)}.evil.example`);
	expect(html).toMatch(/<strong class="[^"]*break-all/);
});

test("a name cannot be blank, or long enough to push the address away", () => {
	for (const blank of ["\u3164", "\u200B", "\u2800 \u115F", "\u034F\n\t"])
		expect(render(blank, "https://a.example")).toContain("Unnamed app");
	const long = render(
		`Claude${"\u3000".repeat(500)}${"x".repeat(500)}`,
		"https://a.example",
	);
	expect(long).not.toContain("x".repeat(61));
	expect(long).not.toContain("\u3000\u3000");
	expect(render(`a${"\u0301".repeat(50)}`, "https://a.example")).not.toContain(
		"\u0301".repeat(3),
	);
});

test("Approve waits a moment, and says when another request is queued", () => {
	const html = renderToStaticMarkup(
		<ApprovalContent
			request={{
				requestId: "r1",
				clientName: "A",
				redirectTo: "https://a.example",
			}}
			busy={false}
			failed={false}
			settling
			another
			onDecide={() => {}}
		/>,
	);
	expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Approve</);
	expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Deny</);
	expect(html).toContain("Another request is waiting");
});
