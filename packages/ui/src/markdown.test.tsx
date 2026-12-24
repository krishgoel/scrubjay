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

// The app opens http and https, and nothing with a name or password in it.
test.each([
	"javascript:alert(1)",
	"mailto:a@evil.example",
	"xmpp:a@evil.example",
	"irc://evil.example",
	"https://bank.example@evil.example/a",
	"https://:secret@evil.example/a",
])("is written out, never linked: %s", (href) => {
	const link = <ExternalLink href={href}>x</ExternalLink>;
	expect(renderToStaticMarkup(link)).not.toMatch(/<a\b/);
	expect(render(`[x](${href})`)).not.toMatch(/<a\b/);
});

test("a link says where it really goes", () => {
	expect(render("[bank.example](https://evil.example/a)")).toContain(
		"(<bdi>evil.example</bdi>)",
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
	"```cancel\nthe meeting\n```",
	"~~~ Cancelled\nthe meeting\n~~~",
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

test("the link goes to the address that was checked", () => {
	expect(render("[w](http:evil.example)")).toContain(
		'href="http://evil.example/"',
	);
});

// The parser's time climbs steeply with these, well inside the length limit.
test("more than a thousand runs of emphasis markers stays plain", () => {
	expect(render("*a* ".repeat(500))).toContain("<em>");
	for (const marker of ["*", "_"])
		expect(render(`${marker}a${marker} `.repeat(501))).not.toContain("<em>");
});

// Short lines cost the parser far more than their length suggests.
test("more than two thousand lines stays plain", () => {
	expect(render("# a\n".repeat(1999))).toContain("<h1");
	for (const end of ["\n", "\r"])
		expect(render(`# a${end}`.repeat(2001))).not.toContain("<h1");
});

test("a long answer from an AI is still formatted", () => {
	const section = [
		"## What changed for the cafe",
		"Deliveries move to **Monday** and the _flour order_ goes out by noon.",
		"- **Ravi** confirms the `order_id` with the supplier\n- Asha updates the rota",
		"1. Check the stock\n2. Send the order",
		"```ts\nconst order_total = price_each * bag_count;\n```",
		"",
	].join("\n\n");
	const answer = section.repeat(80).slice(0, 20_000);
	expect(answer).toHaveLength(20_000);
	const html = render(answer);
	for (const tag of [
		"<h2",
		"<strong>",
		"<em>",
		"<ul>",
		"<ol>",
		"<code",
		"<pre>",
	])
		expect(html).toContain(tag);
});

/** A list nested a screenful at a time, each line under the last. */
const staircase = (lines: number, space: string) =>
	Array.from(
		{ length: lines },
		(_, i) => `${space.repeat(38 * i)}${"- ".repeat(19)}a\n`,
	)
		.join("")
		.concat("\n".repeat(1900))
		.slice(0, 20_000);

// Ways round the first limits, each worth one to three seconds.
test.each([
	"*_".repeat(10_000),
	`${"*_".repeat(999)}[`.repeat(10),
	`${"![".repeat(3000)}a${"](b)".repeat(3000)}`,
	"![".repeat(5000) + "](b)".repeat(2500),
	staircase(18, " "),
	staircase(30, " "),
	staircase(30, "\t"),
	`> ${staircase(18, " ").replaceAll("\n", "\n> ")}`.slice(0, 20_000),
])("a way round the limits is refused unparsed: %#", (text) => {
	const started = performance.now();
	expect(render(text)).toContain("whitespace-pre-wrap");
	// Refusing takes a millisecond or so. Parsing any of these takes far longer.
	expect(performance.now() - started).toBeLessThan(400);
});

test("indentation is measured past quote marks, with tabs as four", () => {
	// Neither has a hundred indent characters in a row, or twenty markers.
	expect(render(`> >${" ".repeat(100)}a`)).not.toContain("<blockquote>");
	expect(render(`- a\n\n${"\t".repeat(25)}b`)).not.toContain("<ul>");
	expect(render(`> >${" ".repeat(99)}a`)).toContain("<blockquote>");
	expect(render(`- a\n\n${"\t".repeat(24)}b`)).toContain("<ul>");
});

// Each of these took the parser between 5 and 60 seconds.
test.each([
	`${"- ".repeat(1000)}a\n${"\n".repeat(47_000)}`,
	`${"- ".repeat(1000)}a\n${"\n".repeat(17_000)}`,
	// The parser skips a byte order mark, so the guard has to as well.
	`\uFEFF${"- ".repeat(1000)}a\n${"\n".repeat(17_000)}`,
	"> - ".repeat(4900),
	"1. ".repeat(4166),
	`${"*a ".repeat(8000)}b${" a*".repeat(8000)}`,
	"*a_ ".repeat(12_000),
	"*a_ ".repeat(4999),
	`${"*a ".repeat(3300)}b${" a*".repeat(3300)}`,
	"[".repeat(19_999),
	"`a ".repeat(6600),
	"*[".repeat(10_000),
	`${"> a\n".repeat(2500)}${"=\n".repeat(5000)}`,
])(
	"hostile text renders quickly: %#",
	(text) => {
		const started = performance.now();
		expect(render(text).length).toBeGreaterThan(text.trim().length / 2);
		expect(performance.now() - started).toBeLessThan(3000);
	},
	120_000,
);
