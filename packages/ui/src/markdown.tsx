import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmTable } from "micromark-extension-gfm-table";
import Markdown, { type Components, type Options } from "react-markdown";
import { Layout, parse } from "./layout.tsx";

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
/** Twenty quote or list markers on one line stall the parser at any length. */
const DEEPLY_NESTED = /^\uFEFF?(?:[ \t]*(?:>|[-+*]|\d{1,9}[.)])){20}/m;

/**
 * Every row of a table is drawn as wide as its widest, so a wide header over
 * many lines makes far more cells than it has characters.
 */
const MAX_CELLS = 20_000;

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

/** Markdown hides some of what was written. This keeps it all on screen. */
function keepEverything(this: unknown) {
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
	return (tree: Node) => showFenceText(tree);
}

const options: Options = {
	components,
	remarkPlugins: [keepEverything],
	// The default blanks addresses it dislikes. `destination` decides instead.
	urlTransform: (url) => url,
};

function fewCells(text: string) {
	const lines = text.split(/\r\n?|\n/);
	// Without a line that divides a header from its rows, there is no table.
	const divides = (line: string) =>
		/^[>|: \t-]+$/.test(line) && line.includes("-") && /[|:]/.test(line);
	if (!lines.some(divides)) return true;
	let widest = 0;
	for (const line of lines) widest = Math.max(widest, line.split("|").length);
	return widest * lines.length <= MAX_CELLS;
}

const quickToParse = (text: string) =>
	text.length <= MAX_FORMATTED &&
	!DEEPLY_NESTED.test(text) &&
	// A tab indents as far as four spaces.
	!DEEPLY_INDENTED.test(text.replaceAll("\t", "    ")) &&
	(text.match(/\*+|_+/g)?.length ?? 0) <= MAX_EMPHASIS_RUNS &&
	(text.match(/!\[/g)?.length ?? 0) <= MAX_IMAGES &&
	fewCells(text) &&
	text.split(/\r\n?|\n/).length <= MAX_LINES;

const plain = (text: string) => <p className="whitespace-pre-wrap">{text}</p>;

function markdown(text: string) {
	try {
		// Called directly (it uses no hooks) so that a failure is caught here.
		return Markdown({ ...options, children: text });
	} catch {
		// Nested too deeply to draw.
		return plain(text);
	}
}

/**
 * Markdown from anywhere. Raw HTML is shown as text, never parsed. `layout` also
 * draws ChatGPT's own tags.
 */
export function SafeMarkdown({
	text,
	layout = false,
}: {
	text: string;
	layout?: boolean;
}) {
	let body: React.ReactNode = plain(text);
	if (quickToParse(text)) {
		const nodes = layout ? parse(text) : [text];
		if (nodes?.length === 1 && typeof nodes[0] === "string")
			body = markdown(nodes[0]);
		else if (nodes) body = <Layout nodes={nodes} draw={markdown} />;
	}
	return <div className="markdown selectable break-words">{body}</div>;
}
