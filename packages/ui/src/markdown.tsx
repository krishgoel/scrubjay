import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmTable } from "micromark-extension-gfm-table";
import Markdown, { type Components, type Options } from "react-markdown";
import { layout } from "./layout.tsx";
import { parse } from "./tags.ts";

/** The parser's time grows with the square of some inputs, so longer text stays plain. */
const MAX_FORMATTED = 20_000;
/**
 * Emphasis markers are matched against each other, so thousands of them take
 * seconds at a length that is otherwise fine.
 */
const MAX_EMPHASIS_RUNS = 1000;
/** Each line costs the parser more than the one before. */
const MAX_LINES = 2000;
/** Pictures opened inside one another cost more with each one. */
const MAX_IMAGES = 100;
/** Lists indented this far can build trees hundreds deep, a line at a time. */
const DEEPLY_INDENTED = /^\uFEFF?(?:[ \t]*>)*[ \t]{100}/m;
/**
 * Twenty quote or list markers on one line stall the parser at any length. A
 * list marker has a space after it, which a divider of dashes doesn't.
 */
const DEEPLY_NESTED =
	/^\uFEFF?(?:[ \t]*(?:>|(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$))){20}/m;

/**
 * Every row of a table is drawn as wide as its widest, so a wide header over
 * many lines makes far more cells than it has characters.
 */
const MAX_CELLS = 20_000;

/**
 * A tagged answer is longer than most and drawn piece by piece: each piece keeps
 * to the limits above, and all of them together to these.
 */
const MAX_TAGGED = 120_000;
/** Finding where code is takes the square of the unmatched backticks. */
const MAX_TICK_RUNS = 3000;
const TOTAL = {
	lines: 2 * MAX_LINES,
	runs: 3 * MAX_EMPHASIS_RUNS,
	images: MAX_IMAGES,
	cells: MAX_CELLS,
};

/** Deeper trees than this overflow the stack while being drawn. */
const MAX_DEPTH = 100;

/**
 * The addresses that become links: the web, which is all the app opens. A name or
 * password in one can make it pose as another site.
 */
function destination(address: string) {
	try {
		const url = new URL(address);
		const web = url.protocol === "http:" || url.protocol === "https:";
		return web && !url.username && !url.password ? url : null;
	} catch {
		return null;
	}
}

/**
 * A link with its real destination beside it, whatever its text claims. An address
 * that may not be a link is written out instead.
 */
export function ExternalLink({
	href,
	children,
}: {
	href: string;
	children: React.ReactNode;
}) {
	const to = destination(href);
	if (!to)
		return (
			<span>
				{children}
				{href && <span className="text-tertiary"> ({href})</span>}
			</span>
		);
	// `bdi` stops right-to-left characters in one part from rearranging the other.
	return (
		<>
			<a
				href={to.href}
				title={to.href}
				target="_blank"
				rel="noreferrer"
				className="text-accent-text underline"
			>
				<bdi>{children}</bdi>
			</a>
			<span className="text-tertiary">
				{" "}
				(<bdi>{to.host}</bdi>)
			</span>
		</>
	);
}

const components: Components = {
	table: ({ children }) => (
		<div className="overflow-x-auto">
			<table>{children}</table>
		</div>
	),
	a: ({ href, children }) => (
		<ExternalLink href={href ?? ""}>{children}</ExternalLink>
	),
	// A one-word opening line is read as a language, but it may be something said.
	code: ({ className, children }) => (
		<>
			{className && (
				<span className="block text-tertiary">
					{className.replace("language-", "")}
				</span>
			)}
			<code>{children}</code>
		</>
	),
	// Loading an image would tell its host that this was read.
	img: ({ alt, src }) => (
		<span className="text-tertiary">
			[image: {alt}] {typeof src === "string" && src}
		</span>
	),
};

interface Node {
	type: string;
	lang?: string | null;
	meta?: string | null;
	value?: string;
	align?: (string | null)[];
	children?: Node[];
}

function showFenceText(node: Node, depth = 0) {
	if (depth > MAX_DEPTH) throw new RangeError("Nested too deeply");
	// More words on a fence's opening line would be dropped, so they join the block.
	if (node.type === "code" && node.meta) {
		node.value = `${node.lang} ${node.meta}\n${node.value}`;
		node.lang = null;
	}
	// Cells past the header's last column would not be drawn.
	if (node.type === "table") {
		const widest = Math.max(
			...(node.children ?? []).map((row) => row.children?.length ?? 0),
		);
		node.align = Array.from(
			{ length: widest },
			(_, i) => node.align?.[i] ?? null,
		);
	}
	for (const child of node.children ?? []) showFenceText(child, depth + 1);
}

/** The one piece of HTML that is drawn, and only in a table's cell. */
function breakLines(node: Node, cell: boolean, depth = 0) {
	if (depth > MAX_DEPTH) return;
	if (cell && node.type === "html" && /^<br[ \t]*\/?>$/i.test(node.value ?? ""))
		node.type = "break";
	const within = cell || node.type === "tableCell";
	for (const child of node.children ?? []) breakLines(child, within, depth + 1);
}

/** Markdown hides some of what was written. This keeps it all on screen. */
function keepEverything(this: unknown, { cell }: { cell: boolean }) {
	// A line like `[Ana]: yes` would be taken as a link definition and vanish.
	const data = (
		this as {
			data(): {
				micromarkExtensions?: unknown[];
				fromMarkdownExtensions?: unknown[];
			};
		}
	).data();
	data.micromarkExtensions ??= [];
	// Tables alone: the rest of GitHub's additions can hide what was written.
	data.micromarkExtensions.push(
		{ disable: { null: ["definition"] } },
		gfmTable(),
	);
	data.fromMarkdownExtensions ??= [];
	data.fromMarkdownExtensions.push(gfmTableFromMarkdown());
	return (tree: Node) => {
		showFenceText(tree);
		breakLines(tree, cell);
	};
}

const options = (cell: boolean): Options => ({
	components,
	remarkPlugins: [[keepEverything, { cell }]],
	// The default blanks addresses it dislikes. `destination` decides instead.
	urlTransform: (url) => url,
});
const PROSE = options(false);
const IN_CELL = options(true);

const count = (text: string, pattern: RegExp) =>
	text.match(pattern)?.length ?? 0;

/** What a piece of markdown costs to draw. */
function cost(text: string) {
	const lines = text.split(/\r\n?|\n/);
	// Without a line that divides a header from its rows, there is no table.
	const divides = (line: string) =>
		/^[>|: \t-]+$/.test(line) && line.includes("-") && /[|:]/.test(line);
	let widest = 0;
	if (lines.some(divides))
		for (const line of lines) widest = Math.max(widest, line.split("|").length);
	return {
		lines: lines.length,
		runs: count(text, /\*+|_+/g),
		images: count(text, /!\[/g),
		cells: widest * lines.length,
	};
}

/** Lines that stall the parser, however few. */
const nested = (text: string) =>
	DEEPLY_NESTED.test(text) ||
	// A tab indents as far as four spaces.
	DEEPLY_INDENTED.test(text.replaceAll("\t", "    "));

function quickToParse(text: string) {
	if (text.length > MAX_FORMATTED || nested(text)) return false;
	const { lines, runs, images, cells } = cost(text);
	return (
		lines <= MAX_LINES &&
		runs <= MAX_EMPHASIS_RUNS &&
		images <= MAX_IMAGES &&
		cells <= MAX_CELLS
	);
}

const plain = (text: string) => <p className="whitespace-pre-wrap">{text}</p>;

function markdown(text: string, how = PROSE) {
	try {
		// Called directly (it uses no hooks) so that a failure is caught here.
		return Markdown({ ...how, children: text });
	} catch {
		// Nested too deeply to draw.
		return plain(text);
	}
}

/** A ChatGPT answer with its tags drawn, or null to treat it as any other text. */
function tagged(text: string) {
	if (text.length > MAX_TAGGED || nested(text)) return null;
	if (cost(text).lines > TOTAL.lines || count(text, /`+/g) > MAX_TICK_RUNS)
		return null;
	const nodes = parse(text);
	if (!nodes || (nodes.length === 1 && nodes[0] === text)) return null;
	const left = { ...TOTAL };
	// Checked as it goes to markdown: the tags have changed the text by now.
	const draw = (piece: string, cell: boolean) => {
		if (!quickToParse(piece)) return plain(piece);
		const spent = cost(piece);
		for (const key of ["lines", "runs", "images", "cells"] as const) {
			left[key] -= spent[key];
			if (left[key] < 0) return plain(piece);
		}
		return markdown(piece, cell ? IN_CELL : PROSE);
	};
	return layout(nodes, { draw, cells: MAX_CELLS });
}

/**
 * Markdown from anywhere. Raw HTML is shown as text, never parsed, but for a
 * `<br>` in a table's cell. `layout` also draws ChatGPT's own tags.
 */
export function SafeMarkdown({
	text,
	layout: tags = false,
}: {
	text: string;
	layout?: boolean;
}) {
	const body =
		(tags ? tagged(text) : null) ??
		(quickToParse(text) ? markdown(text) : plain(text));
	return <div className="markdown selectable break-words">{body}</div>;
}
