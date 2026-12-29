// Drawings show their words and nothing else of their code, a link is named by
// its title, and a tag in a table's cell reads as its words.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SafeMarkdown } from "./markdown.tsx";

const render = (text: string) =>
	renderToStaticMarkup(<SafeMarkdown text={text} layout />);
const words = (html: string) =>
	html.replace(/<[^>]*>/g, " ").replaceAll("&lt;", "<");

const LABEL =
	'<text x="8" y={a.y+4} fontSize="12" fill="#333" onClick={() => a && go(">")}>Label</text>';

test.each([
	`<svg width="10">\n  <path d="M0 0"/>\n  ${LABEL}\n  <text>{a.name}</text>\n  <text>Other</text>\n</svg>`,
	`<svg>\n\n    <g>\n    {rows.map(a => (\n      ${LABEL}\n    ))}\n    </g>\n\n    <text>Other</text>\n</svg>`,
	`<box>\n{rows.map(a => (\n  ${LABEL}\n))}\n{rows.map(() => "Other")}\n</box>`,
])("only words are shown from code and drawings (%#)", (text) => {
	const shown = words(render(text));
	expect(shown).toMatch(
		/Label( · |\s+Interactive part, see the original\s+)Other/,
	);
	expect(shown).not.toMatch(/<|fontSize|#333|a\.|=>|onClick/);
});

test.each([
	['title="Some page" label="Open"', "Some page"],
	['label="Open"', "Open"],
	["", "https://a.example/x"],
])("a link is named by its title, then label, then address: %s", (a, name) => {
	const html = render(`<Link url="https://a.example/x" ${a}/>`);
	expect(html).toContain(`<bdi>${name}</bdi></a>`);
	expect(html).toContain("(<bdi>a.example</bdi>)");
	const inside = render(`<Link url="https://a.example/x" ${a}>Words</Link>`);
	expect(inside).toContain("<bdi>Words</bdi></a>");
});

test.each([
	"| h | i |\n| - | - |\n| a | TAG |",
	"<card>\n| h | i |\n| - | - |\n| a | TAG |\n</card>",
])("a tag in a table's cell reads as its words (%#)", (table) => {
	for (const tag of [
		'<text color="success" weight="medium">b</text>',
		'<badge color="info">b</badge>',
		'<badge label="b"/>',
	]) {
		const html = render(table.replace("TAG", tag));
		expect(html).toMatch(/<td[^>]*>b<\/td>/);
		expect(words(html)).not.toContain("<");
	}
});

test("a tag in a cell that never closes stays as written", () => {
	const html = render("| h |\n| - |\n| <card>b |");
	expect(words(html)).toContain("<card");
});

test.each([
	`<svg>${"<a b={".repeat(15_000)}</svg>`,
	`<svg>${"{<g>".repeat(25_000)}</svg>`,
	`| h |\n| - |\n| ${"<text>".repeat(9000)}${"</text>".repeat(9000)} |`,
])("hostile drawings and rows take no time to speak of (%#)", (text) => {
	const started = performance.now();
	render(text);
	expect(performance.now() - started).toBeLessThan(1500);
});

test.each([
	['<badge label="Status:">Ready</badge>', "Status: Ready"],
	['<badge label="Red"/><badge label="Blue"/>', "Red Blue"],
	['<badge label="Red"/>, then', "Red, then"],
])(
	"labels in a table's cell stay apart from what follows: %s",
	(cell, said) => {
		expect(render(`| h |\n| - |\n| ${cell} |`)).toContain(`>${said}</td>`);
	},
);

test.each([
	// biome-ignore lint/suspicious/noTemplateCurlyInString: it is a chat's code.
	['`Open: ${ok ? "yes" : "no"}`', />yes, no, Open:\s*</],
	// biome-ignore lint/suspicious/noTemplateCurlyInString: the same.
	["`Hi ${`dear ${name} you`} there`", />dear\s+you, Hi\s+there</],
])("a title written as a template says its words once: %s", (code, said) => {
	const html = render(`<card title={${code}}>x</card>`);
	expect(html).toMatch(said);
	expect(words(html)).not.toMatch(/[`"{}]/);
});
