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
	expect(html).toContain("(<bdi>evil.example</bdi>)");
	expect(render("[here](mailto:a@evil.example)")).toContain(
		"(<bdi>a@evil.example</bdi>)",
	);
	// A look-alike letter shows as punycode.
	expect(render("[x](https://bаnk.example)")).toContain("(<bdi>xn--");
});

test("raw HTML stays readable as text", () => {
	expect(render("use <b>this</b>")).toContain("&lt;b&gt;this");
});

test("text too deep or too long to format is still shown", () => {
	expect(render(`${">".repeat(20_000)} deep`)).toContain("deep");
	expect(render(`${"a ".repeat(100_000)}**end**`)).toContain("**end**");
});

// A line that looks like a link definition would otherwise not be shown at all.
test.each([
	"[Alice]: yes",
	"Agenda\n\n[00:01]: hello",
	"```we agreed to cancel\n```",
	"~~~ hello there",
	"[see](notes/plan.md)",
	"![](https://e.example/plan.png)",
])("no words go missing: %s", (text) => {
	const shown = render(text).replace(/<[^>]*>/g, " ");
	for (const word of text.match(/[a-z0-9]{2,}/gi) ?? [])
		expect(shown).toContain(word);
});

test("link text cannot reorder the address shown after it", () => {
	const html = render("[\u202Epay](https://moc.knab.example)");
	expect(html).toMatch(/<bdi>\u202Epay<\/bdi><\/a>/);
	expect(html).toContain("<bdi>moc.knab.example</bdi>");
});

test.each([
	"mailto:help@bank.example?bcc=b@evil.example",
	"mailto:?to=thief@evil.example",
])("a mail link cannot carry hidden recipients: %s", (href) => {
	expect(render(`[mail](${href})`)).not.toMatch(/<a\b/);
});

test("the link goes to the address that was checked", () => {
	expect(render("[w](http:evil.example)")).toContain(
		'href="http://evil.example/"',
	);
});

// Each of these took the parser between 5 and 60 seconds.
test.each([
	`${"- ".repeat(1000)}a\n${"\n".repeat(47_000)}`,
	`${"- ".repeat(1000)}a\n${"\n".repeat(17_000)}`,
	"> - ".repeat(4900),
	"1. ".repeat(4166),
	`${"*a ".repeat(8000)}b${" a*".repeat(8000)}`,
	"*a_ ".repeat(12_000),
	"*a_ ".repeat(4999),
	`${"*a ".repeat(3300)}b${" a*".repeat(3300)}`,
	"[".repeat(19_999),
	"`a ".repeat(6600),
])(
	"hostile text renders quickly: %#",
	(text) => {
		const started = performance.now();
		expect(render(text).length).toBeGreaterThan(text.trim().length / 2);
		expect(performance.now() - started).toBeLessThan(3000);
	},
	120_000,
);
