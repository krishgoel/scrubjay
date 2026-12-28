// The second review of the parser: inputs that stalled it, prose taken for
// code, and limits no test would have missed.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SafeMarkdown } from "./markdown.tsx";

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

const fill = (unit: string, size: number) =>
	unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
const rows = (size: number) =>
	`<b\n\n${"a|".repeat(size / 60)}\n${"-|".repeat(size / 60)}\n${fill(`${"1|".repeat(25)}\n`, size)}`;
const HOSTILE: ((size: number) => string)[] = [
	(n) => `<b\n\n|a|\n|-|\n${"|".repeat(n)}`,
	rows,
	(n) =>
		`<svg><Chart><Link><MapWidgetV2><MapWidgetV3>${rows(n)}</MapWidgetV3></MapWidgetV2></Link></Chart></svg>`,
	(n) => `<box>{${" ".repeat(n)}}</box>`,
	(n) => `<svg><${"a".repeat(n)}</svg>`,
	(n) => `<Link url="x"><${"a".repeat(n)}</Link>`,
	(n) => `<svg>{${fill('"\\', n)}}</svg>`,
	(n) => `<box>{x.map(${fill('"\\', n)})}</box>`,
	(n) => `<svg>{x.map(${fill("{}'", Math.min(n, 19_000))})}</svg>`,
	(n) => `<svg>${fill("{", n)}</svg>`,
	(n) => `<box>${fill("{a =>", n)}</box>`,
	(n) => `<box>{=>${" ".repeat(n)}}</box>`,
	(n) => `<box a={${fill("`${", n)}`,
	(n) => fill("<Link>a", n),
	(n) => fill('<box a="', n),
	(n) => `<card>${fill("\\``` ", n)}`,
	(n) => fill("<box>\n", n),
	(n) => `<card>x</card>${fill("| a |\n|-|\n", n)}`,
];

test.each(HOSTILE.map((shape, i) => [i, shape] as const))(
	"hostile shape %d takes no time to speak of",
	(_, shape) => {
		for (const size of [20_000, 119_000]) {
			const started = performance.now();
			render(shape(size));
			expect(performance.now() - started).toBeLessThan(1000);
		}
	},
);

test.each([
	"{name (optional)}",
	"{either || or both}",
	"{input => output}",
	"{(x+1)}",
	"{[x] done, buy milk}",
	'{"a" means apple}',
	"{open && ready}",
	"{List<String>}",
	"{/* note */}",
])("prose in braces stays: %s", (braces) => {
	expect(words(render(`<card>Set ${braces} here</card>`))).toContain(braces);
});

test("an unclosed brace and quote swallow nothing", () => {
	for (const text of [
		'<card>a {"b\nkept <text>one</text> } more</card>',
		'<svg><text>a {"b</text><text>kept</text></svg>',
	])
		expect(words(render(text))).toContain("kept");
});

test.each(["{rows.map(r => r)}", "{() => <text>kept</text>}", "{x => (x)}"])(
	"what is surely code is one line: %s",
	(code) => {
		const shown = words(render(`<card>${code}</card>`));
		expect(shown).toContain("Interactive part");
		expect(shown).not.toContain("=>");
	},
);

test("a chart's numbers written as strings are kept", () => {
	const html = render('<Chart data={[{label: "Kites", value: "42"}]}/>');
	expect(words(html)).toContain("42");
});

test("too many tags leave the text as written", () => {
	const html = render("<box>a</box>".repeat(1600));
	expect(words(html)).toContain("<box>");
});

const cards = (body: string) => `<card>\n${body}\n</card>\n`.repeat(4);

test("emphasis is capped over all the pieces", () => {
	const html = render(cards("**a** ".repeat(450)));
	expect(html.match(/<strong>/g)?.length).toBeLessThan(1600);
});

test("pictures are capped over all the pieces", () => {
	const html = render(cards("![a](b) ".repeat(60)));
	expect(html.match(/\[image:/g)?.length).toBeLessThanOrEqual(100);
});

// Each would be read as markdown if a character went unescaped.
test.each([
	"*a*",
	"_a_",
	"`a`",
	"[a](https://a.example)",
	"<https://a.example>",
	"# a",
	"> a",
	"&copy;",
	"a \\* b",
	"a\\.b",
	"~~~",
	"***",
	"---",
	"- a",
	"+ a",
	"1. a",
	"1) a",
])("a value is only words: %s", (value) => {
	const html = render(`<Entity value="${value}"/>`);
	expect(html).toMatch(/^<div[^>]*><div><p>[^<]*<\/p><\/div><\/div>$/);
	expect(words(html).trim()).toBe(value);
});

test("a value cannot end a table's cell or head a heading", () => {
	const cell = render('| h |\n| - |\n| <Entity value="a|b"/> |');
	expect(cell).toContain("a|b</td>");
	expect(render('Above\n<Entity value="==="/>')).not.toContain("<h1");
});

test("a value cannot open a link that the text after it closes", () => {
	const html = render('<Entity value="[x"/>](https://a.example)');
	expect(words(html)).toContain("[x](");
});

test.each([
	['<card>{rows.map(() => "$5")}</card>', "$5"],
	["<Entity><svg><text>Kite</text></svg></Entity>", "Kite"],
	['<svg><text>{Note: "first\nkept}</text></svg>', "kept"],
])("labels are kept, and shown without markup: %s", (text, shown) => {
	const html = words(render(text));
	expect(html).toContain(shown);
	expect(html).not.toContain("<");
});

test("a closing tag in a code span closes nothing in a cell", () => {
	const html = render("| a | b |\n| - | - |\n| `</box>` | <box>never |");
	expect(words(html)).toContain("<box>never");
});

test("an apostrophe after a brace opens no string", () => {
	const html = render(
		"<svg>{rows.map((row) => (\n<text>{row.label}'s share</text>\n))}</svg>",
	);
	expect(words(html)).toContain("s share");
	expect(words(html)).not.toContain(".map");
});

test("a fragment holds words like any tag", () => {
	const html = render(
		"<svg>{rows.map((row) => (<>{row.label}'s share</>))}</svg>",
	);
	expect(words(html)).toContain("s share");
	expect(words(html)).not.toContain(".map");
});

test("an empty pair of signs in a label stays", () => {
	const html = render("<svg><text>a <> b </> c</text></svg>");
	expect(words(html)).toContain("a <> b </> c");
});

test.each([
	"<svg>{<> </x> }</>kept</svg>",
	"<svg><><text>kept</text></></svg>",
])("a fragment, well made or not, loses no words: %s", (text) => {
	const shown = words(render(text));
	expect(shown).toContain("kept");
	expect(shown).not.toContain("<> ·");
});

test.each([
	[
		"<box>\n<text>Type { to open a block.</text>\n<text>Add your fields next.</text>\n<text>Finish with }</text>\n</box>",
		["Type { to open a block.", "Add your fields next.", "Finish with }"],
	],
	["<card>Pass {the <input> element} to it</card>", ["Pass {the", "element}"]],
	["<svg><text>Set {A} and {B}</text></svg>", ["A", "and", "B"]],
	[
		"<card>{rows.map(() => <text>Set {A} and {B}</text>)}</card>",
		["A", "and", "B"],
	],
])("braces that only look like code keep their words (%#)", (text, kept) => {
	for (const word of kept) expect(words(render(text))).toContain(word);
});

test.each(["{a + b}", "{total()}", "{row.name}", '{open ? "" : x}'])(
	"an expression in a drawing is left out: %s",
	(code) => {
		const shown = words(render(`<svg><text>kept ${code}</text></svg>`));
		expect(shown).toContain("kept");
		expect(shown).not.toContain("{");
	},
);

test.each([
	`<b\n\n${"a|".repeat(9998)}\n${"-|".repeat(9998)}\n${"x\n".repeat(3990)}`,
	`<b\n\n${`${"- ".repeat(19)}a\n`.repeat(2830)}`,
])("rows without pipes and markers on every line are counted (%#)", (text) => {
	const started = performance.now();
	render(text);
	expect(performance.now() - started).toBeLessThan(700);
});

test("an ordinary long list is still drawn", () => {
	const html = render(`<card>x</card>\n\n${"- one\n  - two\n".repeat(900)}`);
	expect(html).toContain("<li>");
});

// Under the total of markers, but all on one line: the pass for code never
// finishes it in time.
test("a deeply nested line is turned away before the pass for code", () => {
	const started = performance.now();
	render(`<b\n\n${"- ".repeat(1900)}a\n${"\n".repeat(3900)}`);
	expect(performance.now() - started).toBeLessThan(1000);
});

// A divider that is one only once its tag has gone slips past the first look.
test("table cells are capped over all the pieces", () => {
	const table = `${"a|".repeat(100)}\n${"-|".repeat(100)}<Cite/>\n${"1\n".repeat(60)}`;
	const html = render(`<card>\n${table}</card>\n`.repeat(4));
	expect(html.match(/<td/g)?.length ?? 0).toBeLessThan(20_000);
});

test("a long divider doesn't stop an answer from being drawn", () => {
	const divider = "-".repeat(40);
	expect(render(`Plan\n\n${divider}\n\n**go**`)).toContain("<strong>");
	const html = render(`<card>**go**</card>\n\n${divider}\n\nafter`);
	expect(html).toContain("<strong>");
	expect(html).not.toContain("card");
});
