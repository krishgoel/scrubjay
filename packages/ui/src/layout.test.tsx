// ChatGPT writes layout tags in its answers. Drawing them must not let a
// stranger's text do anything, hide anything or stall the window.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SafeMarkdown } from "./markdown.tsx";

const render = (text: string) =>
	renderToStaticMarkup(<SafeMarkdown text={text} layout />);
const words = (html: string) => html.replace(/<[^>]*>/g, " ");
/** The names of the attributes that reached the page. */
const attributes = (html: string) =>
	[...html.matchAll(/<[a-z][a-z0-9]*((?:\s+[a-zA-Z-]+="[^"]*")*)\/?>/g)]
		.flatMap((tag) => [...(tag[1] ?? "").matchAll(/([a-zA-Z-]+)=/g)])
		.map((found) => found[1]);

const HOSTILE =
	'style="position:fixed;inset:0" className="button button-danger" class="title" onClick="alert(1)" id="root" href="javascript:alert(1)" src="https://evil.example/x.png" color="constructor" gap="__proto__"';

test.each([
	"box",
	"row",
	"grid",
	"card",
	"text",
	"title",
	"badge",
	"button",
	"input",
	"AsyncImage",
	"Chart",
	"svg",
	"video",
	"source",
	"Entity",
	"Cite",
	"WritingBlock",
	"CodeBlock",
	"math",
])("no attribute of %s reaches the page", (name) => {
	const html = render(`<${name} ${HOSTILE}>seen</${name}>`);
	expect(html).not.toMatch(/<(script|img|video|source|iframe|button|input)\b/);
	expect(html).not.toMatch(/<a\b/);
	for (const attribute of attributes(html))
		expect(["class"]).toContain(attribute as string);
	expect(html).not.toMatch(/button-danger|position:|alert\(1\)|evil\.example/);
});

test("nothing is loaded for a picture, and a link says where it goes", () => {
	const html = render(
		'<AsyncImage query="red kite" src="https://evil.example/x.png"/>\n<Link href="https://evil.example/a">bank.example</Link>\n<Link href="javascript:alert(1)">no</Link>',
	);
	expect(html).not.toMatch(/<img\b/);
	expect(words(html)).toContain("Image: red kite");
	expect(html).toContain("(<bdi>evil.example</bdi>)");
	expect(html).not.toContain('href="javascript');
});

test("what a tag says as a value cannot turn into markup", () => {
	const html = render('See <Entity value="[x](https://evil.example) *a*"/>.');
	expect(html).not.toMatch(/<a\b|<em>/);
	expect(words(html)).toContain("[x](https://evil.example) *a*");
});

test("tags in code are left as written", () => {
	const html = render("`<card>a</card>`\n\n```\n<row>b</row>\n```");
	expect(words(html)).toContain("&lt;card&gt;a&lt;/card&gt;");
	expect(words(html)).toContain("&lt;row&gt;b&lt;/row&gt;");
});

test.each([
	"<unknown>kept</unknown>",
	"<card>never closed",
	"closed only</card> here",
	"<card><text>crossed</card></text>",
	'<box a="unfinished>words</box>',
	'<radio label="Monthly"/> <select><option>Yearly</option></select>',
	'<card title="Plan"><text value="Draft"/></card>',
	"<svg><text>Axis</text><path d='M0'/></svg>",
])("no words go missing: %s", (text) => {
	const shown = words(render(text));
	for (const word of ["kept", "never", "closed", "here", "crossed", "words"])
		if (text.includes(word)) expect(shown).toContain(word);
	for (const word of ["Monthly", "Yearly", "Plan", "Draft", "Axis"])
		if (text.includes(word)) expect(shown).toContain(word);
});

test("indented content is not taken for code, and markdown works", () => {
	const html = render(
		"<card>\n    <text>\n      **Bold** words\n    </text>\n</card>",
	);
	expect(html).toContain("<strong>Bold</strong>");
	expect(html).not.toContain("<pre");
});

test("thousands of tags stay quick, and too deep stays as text", () => {
	const started = performance.now();
	for (const text of [
		"<box>".repeat(4000),
		"</box>".repeat(3000),
		"<svg>".repeat(4000),
		'<box a="'.repeat(2500),
		"<box ".repeat(4000),
		`${"<box>".repeat(1000)}x${"</box>".repeat(1000)}`,
		"<icon/>".repeat(2800),
		"` `` ``` <card>".repeat(1300),
	])
		render(text);
	expect(performance.now() - started).toBeLessThan(3000);
	const deep = `${"<box>".repeat(40)}bottom${"</box>".repeat(40)}`;
	expect(words(render(deep))).toContain("&lt;box&gt;");
});

test("the size limits still hold", () => {
	const long = `<card>x</card>**end**${" a".repeat(20_000)}`;
	expect(render(long)).not.toContain("<strong>");
});

test("only asked for, tags are drawn", () => {
	const html = renderToStaticMarkup(<SafeMarkdown text="<card>a</card>" />);
	expect(words(html)).toContain("&lt;card&gt;");
});

test("a table draws, and a cell too many is still shown", () => {
	const html = render("a | b\n--|--:\n1 | 2 | extra");
	expect(html).toContain("<table");
	expect(html).toContain("text-align:right");
	expect(words(html)).toContain("extra");
});

test("a table too wide for its length stays text", () => {
	const wide = `${"a|".repeat(500)}\n${"-|".repeat(500)}\n${"1\n".repeat(500)}`;
	expect(render(wide)).not.toContain("<table");
});

test("indented code stays code", () => {
	const html = render("Intro:\n\n    <card>literal</card>");
	expect(words(html)).toContain("&lt;card&gt;literal");
});

test("what a picture or an entity holds is still said", () => {
	expect(words(render("<AsyncImage>red kite</AsyncImage>"))).toContain(
		"red kite",
	);
	expect(words(render("<Entity><text>Ada</text></Entity>"))).toContain("Ada");
});

test("pipes without a table leave the formatting alone", () => {
	const text = `**b** ${"|".repeat(300)}\n${"line\n".repeat(100)}`;
	expect(render(text)).toContain("<strong>b</strong>");
});

test("an indented card under a list item is still a card", () => {
	const html = render("1. Open the menu\n\n    <card>Choose Dark</card>");
	expect(words(html)).not.toContain("&lt;card");
});

test("an entity's separate words stay separate", () => {
	const html = render("<Entity><text>Ada</text><text>Lovelace</text></Entity>");
	expect(words(html)).toContain("Ada Lovelace");
});

test("code inside a list item stays code", () => {
	const html = render("1. Install the tool\n\n       <card>npm install</card>");
	expect(words(html)).toContain("&lt;card&gt;");
});

test("punctuation stays against the word before it", () => {
	const html = render("<Entity>see <text>Ada</text>.</Entity>");
	expect(words(html)).toContain("see Ada.");
});

test("a card under a nested list item is still a card", () => {
	const html = render("- Parent\n\n    - Child\n\n      <card>deep</card>");
	expect(words(html)).not.toContain("&lt;card");
});

test("a word against a tag stays a word", () => {
	const html = render("<Entity>see<text>Ada</text></Entity>");
	expect(words(html)).toContain("see Ada");
});

test("a list beside a card keeps its shape", () => {
	const html = render("- Parent\n\n    - Child\n\n      <card>deep</card>");
	expect(html.match(/<ul>/g)).toHaveLength(2);
});

test("an indented marker in a paragraph starts no list", () => {
	const html = render("Steps:\n    1. first\n\n    <card>literal</card>");
	expect(words(html)).toContain("&lt;card&gt;");
});

test("a sentence's full stop keeps the next tag's word apart", () => {
	const html = render("<Entity>Dr.<text>Ada</text></Entity>");
	expect(words(html)).toContain("Dr. Ada");
});

test("prose after a card in a list stays prose", () => {
	const html = render(
		"1. Open\n\n    <card>Menu</card>\n\n    Then choose Dark.",
	);
	expect(html).not.toContain("<pre");
});

test.each([
	["<Entity><text>Ada</text>'s</Entity>", "Ada&#x27;s"],
	["<Entity>/usr<text>/local</text></Entity>", "/usr/local"],
	["<Entity>path/<text>local</text></Entity>", "path/local"],
])("joined words stay joined: %s", (text, shown) => {
	expect(words(render(text))).toContain(shown);
});

test("an indented paragraph after a word's tag stays in its step", () => {
	const html = render("1. Open <Entity>menu</Entity>\n\n    Then choose Dark.");
	expect(html).toMatch(/Dark\.<\/p>\s*<\/li>/);
});

test.each([
	["<Entity><text>Cost</text>$5</Entity>", "Cost $5"],
	["<Entity><text>see (</text>Ada)</Entity>", "see (Ada)"],
])("words beside punctuation read as written: %s", (text, shown) => {
	expect(words(render(text))).toContain(shown);
});

test("a word's tag after a card keeps the next paragraph prose", () => {
	const html = render(
		"1. Open\n\n    <card>Menu</card>\n\n    See <Entity>Docs</Entity>\n\n    Then choose Dark.",
	);
	expect(html).not.toContain("<pre");
});

test("code right under a heading stays code after a card", () => {
	const html = render(
		"<card>Plan</card>\n\n## Steps <Entity>setup</Entity>\n    run it",
	);
	expect(html).toContain("<pre");
});

test("spaces in the middle of a line stay a gap", () => {
	const html = render("<card>a</card>\n\nIs <Entity>42</Entity>    dollars");
	expect(words(html)).not.toContain("42dollars");
});

test("words on a card's own line are not code", () => {
	expect(render("<card>Menu</card>    Then choose Dark.")).not.toContain(
		"<pre",
	);
});
