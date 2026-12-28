// What a second reviewer broke: size limits that the tags got round, code drawn
// as layout, and words that vanished.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SafeMarkdown } from "./markdown.tsx";
import { drawsTags } from "./reader.tsx";

const render = (text: string) =>
	renderToStaticMarkup(<SafeMarkdown text={text} layout />);
const words = (html: string) =>
	html
		.replace(/<[^>]*>/g, " ")
		.replaceAll("&quot;", '"')
		.replaceAll("&#x27;", "'")
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&amp;", "&");

test.each([
	`<box/>${"- ".repeat(9900)}x`,
	`<Entity value="${"- ".repeat(9900)}x"/>`,
	`${"a|".repeat(3000)}\n${"-|".repeat(3000)}<Cite/>\n${"1\n".repeat(1990)}`,
	`${"!<icon/>[".repeat(1300)}a${"](x)".repeat(1300)}`,
	"<CodeBlock>".repeat(9000),
	`<card>${"\\``` ".repeat(20_000)}`,
])("the limits hold for what the tags turn into (%#)", (text) => {
	const started = performance.now();
	const html = render(text);
	expect(performance.now() - started).toBeLessThan(1500);
	expect(html.match(/<t[dh]/g)?.length ?? 0).toBeLessThan(20_000);
});

test.each([
	"> ~~~\n> <Cite/>secret\n> ~~~",
	"> ```\n> <Cite/>secret",
	">     <Cite/>secret",
	"- item\n\n  ```\n  <Cite/>secret\n  ```",
	"- item\n\n      <Cite/>secret",
	"```\nx\n```\n    <Cite/>secret",
	"Title\n===\n    <Cite/>secret",
	"***\n    <Cite/>secret",
	"\\` `<Cite/>secret`",
	"<card>\n\n    ```\n    <Cite/>secret\n    ```\n</card>",
])("code is shown as written: %s", (text) => {
	expect(words(render(text))).toContain("<Cite/>secret");
});

test.each([
	["<spacer>kept</spacer>", "kept"],
	['<divider label="kept"/>', "kept"],
	['<Link href="https://a.example"><Entity value="Ada"/></Link>', "Ada"],
	['<svg><Entity value="Ada"/></svg>', "Ada"],
	[
		'<Link href="https://a.example">List<String> type</Link>',
		"List<String> type",
	],
	['<Entity value="">kept</Entity>', "kept"],
	['<AsyncImage query="kite" alt="perched"/>', "perched"],
	['<CodeBlock title="setup.sh">ls</CodeBlock>', "setup.sh"],
	['<Entity value="---"/>', "---"],
	['Above\n<Entity value="==="/>', "==="],
])("no words vanish: %s", (text, shown) => {
	expect(words(render(text))).toContain(shown);
});

test("a code block keeps its indents", () => {
	const html = render("<CodeBlock>\n  if a:\n      b\n</CodeBlock>");
	expect(html).toContain("if a:\n    b");
});

test("data written with quoted keys is not shown raw", () => {
	expect(words(render('<Chart data={[{"a":1}]}/>'))).not.toContain("<Chart");
});

test("a tag in a markdown table's cell leaves the table whole", () => {
	const html = render(
		"| a | b |\n| - | - |\n| <card>x</card> | <Entity>y</Entity> |\n| z | w |",
	);
	expect(html.match(/<tr/g)).toHaveLength(3);
});

// The guards, each of which a test must miss when it goes.
test("tags are drawn in ChatGPT's own answers and nowhere else", () => {
	expect(drawsTags("chatgpt", "assistant")).toBe(true);
	expect(drawsTags("chatgpt", "user")).toBe(false);
	expect(drawsTags("claude", "assistant")).toBe(false);
});

test("only known tags are drawn, and a closing tag takes no attributes", () => {
	expect(words(render("<madeup>a</madeup>"))).toContain("<madeup>");
	expect(words(render("<card>a</card x=1>"))).toContain("<card>");
});

test("a link's address is encoded, and its words lose their tags", () => {
	const html = render(
		'<Link href="https://a.example/x y>z"><text>here</text></Link>',
	);
	expect(html).toContain('href="https://a.example/x%20y%3Ez"');
	expect(words(html)).not.toContain("<text>");
});

test("only listed colours and spacing are used", () => {
	const html = render('<text color="red-500 hidden" gap="96">a</text>');
	expect(html).not.toMatch(/red-500|hidden|gap-96/);
});

test("a value cannot become markup", () => {
	const html = render('<Entity value="**a** <b> `c` ![d](e) 1. f"/>');
	expect(html).not.toMatch(/<(strong|b|code|img|ol)\b/);
});

// Random nestings: every word that goes in comes out, except what citations and
// icons say.
test("words in are words out", () => {
	let seed = 7;
	const pick = (n: number) => {
		seed = (seed * 48271) % 2147483647;
		return seed % n;
	};
	const tags = [
		..."box col row grid card list form spacer divider text title".split(" "),
		..."caption label badge Entity WritingBlock radio button Rating".split(" "),
		..."grid-item list-item table table-row table-cell".split(" "),
		..."svg Chart MapWidgetV2 AsyncImage AsyncImageGroup select".split(" "),
	];
	for (let round = 0; round < 400; round++) {
		let count = 0;
		const meant: string[] = [];
		const word = () => {
			const made = `w${round}x${count++}z`;
			meant.push(made);
			return made;
		};
		const build = (depth: number): string => {
			const parts: string[] = [];
			for (let i = 0; i <= pick(3); i++) {
				const kind = pick(depth > 3 ? 3 : 8);
				if (kind === 0) parts.push(word());
				else if (kind === 1) parts.push(`<Cite ref="x"/>`);
				else if (kind === 2) parts.push(`<text value="${word()}"/>`);
				else {
					const name = tags[pick(tags.length)];
					const said = pick(3) ? "" : ` title="${word()}"`;
					parts.push(`<${name}${said}>${build(depth + 1)}</${name}>`);
				}
			}
			return parts.join(["\n", " ", "\n\n", "\n    "][pick(4)]);
		};
		const text = build(0);
		const shown = words(render(text));
		const missing = meant.filter((made) => !shown.includes(made));
		if (missing.length) console.log(JSON.stringify(text), missing);
		expect(missing).toEqual([]);
	}
});

test("a link's words lose a tag that never closed", () => {
	const html = render('<Link href="https://a.example"><text>here</Link>');
	expect(words(html)).not.toContain("<text>");
});

test("a row with no leading pipe stays in its table", () => {
	const html = render("a | b\n--|--\n<card>Kite</card> | flies");
	expect(html.match(/<tr/g)).toHaveLength(2);
	expect(html).toMatch(/flies<\/td>/);
});

test("a long row full of tags is looked at once", () => {
	const row = `| ${"<box>".repeat(20_000)} |`;
	const started = performance.now();
	render(`| a |\n| - |\n${row}`);
	expect(performance.now() - started).toBeLessThan(500);
});
