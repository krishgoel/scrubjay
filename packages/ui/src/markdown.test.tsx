// Imported text is written by strangers. None of it may run, load or disguise itself.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ExternalLink, SafeMarkdown } from "./markdown.tsx";

const render = (text: string) =>
	renderToStaticMarkup(<SafeMarkdown text={text} />);

test.each([
	'<script>alert(1)</script> <img src="https://evil.example/x.png" onerror="alert(1)">',
	'<iframe src="https://evil.example"></iframe> <a href="javascript:alert(1)">x</a>',
	"![pixel](https://evil.example/track.png)",
	"![pixel][p]\n\n[p]: https://evil.example/track.png",
	"[x](javascript:alert(1)) [x](JAVASCRIPT:alert(1)) [x](&#106;avascript:alert(1))",
	"[x](data:text/html,hi) [x](file:///etc/passwd) <javascript:alert(1)>",
	"[x](/settings) [x](../x) [x](//evil.example) [x](#top)",
])("nothing runs, loads or navigates: %s", (text) => {
	const html = render(text);
	expect(html).not.toMatch(/<(script|img|iframe|link)\b/);
	expect(html).not.toMatch(/<a\b/);
});

// The renderer lets some of these through, and record addresses skip it.
test.each(["javascript:alert(1)", "xmpp:a@evil.example", "irc://evil.example"])(
	"only web and mail addresses are links: %s",
	(href) => {
		const link = <ExternalLink href={href}>x</ExternalLink>;
		expect(renderToStaticMarkup(link)).not.toMatch(/<a\b/);
		expect(render(`[x](${href})`)).not.toMatch(/<a\b/);
	},
);

test("a link says where it really goes", () => {
	const html = render("[bank.example](https://bank.example@evil.example/a)");
	expect(html).toContain("(evil.example)");
	expect(render("[here](mailto:a@evil.example)")).toContain("(a@evil.example)");
	// A look-alike letter shows as punycode.
	expect(render("[x](https://bаnk.example)")).toContain("(xn--");
});

test("raw HTML stays readable as text", () => {
	expect(render("use <b>this</b>")).toContain("&lt;b&gt;this");
});

test("text too deep or too long to format is still shown", () => {
	expect(render(`${">".repeat(20_000)} deep`)).toContain("deep");
	expect(render(`${"a ".repeat(100_000)}**end**`)).toContain("**end**");
});
