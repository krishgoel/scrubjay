// Tags with hyphens, values written as code, and code between tags. All of it
// is a stranger's text: it is read, never run.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SafeMarkdown } from "./markdown.tsx";

const render = (text: string, layout = true) =>
	renderToStaticMarkup(<SafeMarkdown text={text} layout={layout} />);
const words = (html: string) =>
	html
		.replace(/<[^>]*>/g, " ")
		.replaceAll("&quot;", '"')
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&amp;", "&");

test.each([
	"grid-item",
	"list-item",
	"table-row",
	"table-cell",
	"radio-group",
	"segmented-control",
])("%s is drawn, and none of its attributes reach the page", (name) => {
	const html = render(
		`<${name} span={2} align="right" width={\`\${n}%\`} style={{color: "red"}} onChange={v => set({...x, [k]: v})}>seen</${name}>`,
	);
	expect(words(html)).toContain("seen");
	expect(words(html)).not.toContain(`<${name}`);
	expect(html).not.toMatch(/style=|onchange|set\(|<input|<button/i);
});

test("a table of tags is a real table, and keeps what is loose in it", () => {
	const html = render(
		'<table>\n  <table-row>\n    <table-cell>Kite</table-cell>\n    <table-cell align="right">4<br>5</table-cell>\n  </table-row>\n  loose words\n</table>',
	);
	expect(html.match(/<tr/g)).toHaveLength(2);
	expect(html.match(/<td/g)).toHaveLength(3);
	expect(html).toContain("text-right");
	expect(html).toContain("<br/>");
	expect(words(html)).toContain("loose words");
});

test("a table too wide for its rows is stacked instead", () => {
	const cell = "<table-cell>a</table-cell>";
	const html = render(
		`<table><table-row>${cell.repeat(300)}</table-row>${`<table-row>${cell}</table-row>`.repeat(300)}</table>`,
	);
	expect(html).not.toContain("<td");
});

test("br breaks a line in a table's cell, and is text anywhere else", () => {
	const table = render("| a |\n| - |\n| one<br/>two |", false);
	expect(table).toContain("<br/>");
	expect(words(table)).not.toContain("<br");
	expect(words(render("one<br>two", false))).toContain("one<br>two");
	const other = render('| a |\n| - |\n| <br onclick="x"> <b>b</b> |', false);
	expect(other).not.toMatch(/<br|<b>/);
});

test.each([
	"<box border={{size: 1}}>seen</box>",
	"<box onChange={v => set({...x, [k]: v})}>seen</box>",
	'<box marks={[{y: 1, label: "a > b }"}]}>seen</box>',
	"<box width={`$" + "{n}% }`}>seen</box>",
	'<box title="a > b < c">seen</box>',
])("a value holding braces and signs ends where it should: %s", (text) => {
	const shown = words(render(text));
	expect(shown).toContain("seen");
	expect(shown).not.toContain("<box");
	expect(shown).not.toMatch(/size|set\(|marks|\$\{/);
});

test("a value that never closes leaves the tag as text", () => {
	expect(words(render("<box a={{b: 1}>seen</box>"))).toContain("<box a={{b");
});

test("code between tags is one quiet line that keeps its words", () => {
	const html = render(
		'<box>\n  {items.map(item => (\n    <row key={item}><text value="Daily"/><text>Bird\'s eye</text></row>\n  ))}\n  {open && "Weekly"}{" "}\n</box>',
	);
	const shown = words(html);
	expect(shown).toContain("Interactive part, see the original");
	for (const word of ["Daily", "Weekly", "Bird"]) expect(shown).toContain(word);
	expect(shown).not.toMatch(/items\.map|=>/);
});

test("braces in prose, or outside every tag, stay as written", () => {
	expect(words(render("Use {name} here"))).toContain("{name}");
	expect(words(render("<box>Use {name} here</box>"))).toContain("{name}");
	expect(words(render("{items.map(x)}"))).toContain("{items.map(x)}");
	expect(words(render("<box>`{a && b}`</box>"))).toContain("{a && b}");
});

test("a picture group and a rating keep their words", () => {
	const html = render(
		'<AsyncImageGroup query={["red kite", "barn owl"]}/>\n<Rating data={[{label: "Great", score: 4}]}/>\n<segmented-control options={[{label: "Day", value: "d"}]}/>',
	);
	for (const word of ["Image: red kite, barn owl", "Great", "Day"])
		expect(words(html)).toContain(word);
	expect(html).not.toContain("<img");
});

test("a long tagged answer is drawn piece by piece, up to a cap", () => {
	const piece = `<card>\n${"word ".repeat(3000)}\n</card>\n`;
	expect(words(render(piece.repeat(3)))).not.toContain("<card>");
	expect(words(render(piece.repeat(9)))).toContain("<card>");
	expect(words(render("word ".repeat(5000), true))).toContain("word");
});

test.each([
	"<box a={".repeat(15_000),
	'<box a="'.repeat(15_000),
	`<box a='${"<box b ".repeat(15_000)}`,
	`<box a={\`${"${".repeat(50_000)}`,
	`<box>${"{a(".repeat(30_000)}`,
	`<box a={${'"\\'.repeat(50_000)}`,
	"<box/>".repeat(19_000),
	`<card></card>${"<Entity>a</Entity>    \n\n    b".repeat(3000)}`,
])("hostile values take no time to speak of (%#)", (text) => {
	const started = performance.now();
	render(text);
	expect(performance.now() - started).toBeLessThan(1500);
});
