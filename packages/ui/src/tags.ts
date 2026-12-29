/**
 * Reads the layout tags ChatGPT writes in its answers. The text is a
 * stranger's: nothing is evaluated, and what isn't understood stays as text.
 * Every scan is bounded, so no input takes more than a few passes over it.
 */

import { parse as markdownParser, postprocess, preprocess } from "micromark";
import { gfmTable } from "micromark-extension-gfm-table";
import { expression, READABLE, readTag, SURELY_CODE, wordsIn } from "./scan.ts";

export interface Element {
	name: string;
	attributes: Record<string, string>;
	children: Node[];
}
export type Node = string | Element;

/** Read whole: a closing tag ends them, whatever is inside. */
const RAW = new Set([
	"CodeBlock",
	"math",
	"svg",
	"Chart",
	"MapWidgetV2",
	"MapWidgetV3",
	"Link",
]);
const KNOWN = new Set([
	...RAW,
	...["box", "col", "row", "grid", "card", "list", "form", "table", "spacer"],
	...["grid-item", "list-item", "table-row", "table-cell"],
	...["divider", "text", "title", "caption", "label", "badge", "Entity"],
	...["Cite", "MemoryCite", "FileCite", "icon", "AsyncImage"],
	...["AsyncImageGroup", "WritingBlock", "radio", "slider", "button"],
	...["checkbox", "input", "Rating", "segmented", "select", "video", "source"],
	...["radio-group", "segmented-control"],
]);
const MAX_DEPTH = 20;
const MAX_TAGS = 3000;
const MAX_CELLS = 20_000;
const MAX_NESTED = 2000;
/** A code fence, a run of backticks, the start of a tag, or of an expression. */
const NEXT = /^[ \t]*(`{3,}|~{3,})|(`+)|<(?=\/?[A-Za-z])|\{/gm;
/** Tags that stand in a line of text, and so cut nothing. */
const IN_A_LINE = new Set([
	...["Entity", "Link", "Cite", "MemoryCite", "FileCite", "icon"],
]);
/** Tags read whole whose words are picked out when shown. */
const DRAWN = /^(svg|Chart|MapWidget)/;
/** A line that starts a list item. */
const ITEM = /^ *(?:[-+*]|\d{1,9}[.)])[ \t]/m;

/** A value as words, which markdown must not read as anything else. */
const literal = (value: string) =>
	value
		.replace(/\s+/g, " ")
		.replace(/[\\`*_[\]<>#|~!&]/g, "\\$&")
		// At the start of a line these would make a rule, a heading or a list.
		.replace(/^( ?)([-=+:])/, "$1\\$2")
		.replace(/^( ?\d+)([.)])/, "$1\\$2");

/** Every word in what a tag holds, however it is wrapped. */
export function wordsOf(nodes: Node[]): string {
	let all = "";
	let tagged = false;
	for (const node of nodes) {
		const element = typeof node !== "string";
		const words = element
			? [
					...READABLE.map((word) => node.attributes[word]),
					// A drawing holds its source, not words.
					DRAWN.test(node.name)
						? wordsIn(node.children.join("")).join(" ")
						: wordsOf(node.children),
				]
					.filter(Boolean)
					.join(" ")
			: node;
		// A tag's words stand apart. Punctuation, an apostrophe or a slash after
		// them, and a bracket or a slash before them, stay attached.
		const last = all.slice(-1);
		const apart = element
			? /[^\s([/'"-]/.test(last) && !/^[/'.,;:!?)\]]/.test(words)
			: tagged && /[^\s([/-]/.test(last) && /^[\p{L}\p{N}\p{Sc}]/u.test(words);
		all += apart ? ` ${words}` : words;
		tagged = element;
	}
	return all;
}

/**
 * What stands in a line of text for a tag that belongs inside one. `say` makes
 * words safe for wherever that line is going.
 */
function inline(element: Element, say: (words: string) => string) {
	const { name, attributes, children } = element;
	if (name === "Entity") {
		const all = [...READABLE.map((word) => attributes[word])];
		all.push(wordsOf(children).trim());
		return say([...new Set(all)].filter(Boolean).join(" "));
	}
	if (name === "Link") {
		const to = attributes.href ?? attributes.url ?? "";
		const said = say(
			withoutKnownTags(wordsOf(children)).trim() ||
				attributes.title ||
				attributes.label ||
				to,
		);
		// `ExternalLink` then decides whether it may be a link at all.
		return to
			? `[${said}](<${to.replace(/[<>\\\s]/g, encodeURIComponent)}>)`
			: said;
	}
	// Citations and icons point at things that aren't here.
	const nothing = ["Cite", "MemoryCite", "FileCite", "icon"].includes(name);
	return nothing ? "" : undefined;
}

/** A known tag left over in a link's words; `List<String>` is not one. */
const withoutKnownTags = (text: string) =>
	text.replace(/<\/?([A-Za-z][\w-]*)(?![\w-])[^<>]*>/g, (tag, name) =>
		KNOWN.has(name) ? " " : tag,
	);

/**
 * Where markdown itself says there is code, and tables. Only the block shapes
 * and code spans are read, which is quick whatever the text.
 */
function shapes(text: string, tables: boolean) {
	const found = {
		/** Fences and code spans, in order. */
		code: [] as [number, number][],
		tables: [] as [number, number][],
		indented: [] as [number, number][],
		/** Where each line of indented code starts. */
		codeLines: new Set<number>(),
	};
	const parser = markdownParser({
		extensions: [
			...(tables ? [gfmTable()] : []),
			{
				disable: {
					null: [
						...["definition", "htmlFlow", "htmlText", "autolink"],
						...["attention", "labelStartLink", "labelStartImage", "labelEnd"],
					],
				},
			},
		],
	});
	const chunks = preprocess()(text, undefined, true);
	for (const [kind, token] of postprocess(parser.document().write(chunks))) {
		if (kind !== "enter") continue;
		const range: [number, number] = [token.start.offset, token.end.offset];
		if (token.type === "codeFenced" || token.type === "codeText")
			found.code.push(range);
		else if (token.type === "table") found.tables.push(range);
		else if (token.type === "codeIndented") {
			found.indented.push(range);
			let line = text.lastIndexOf("\n", range[0]) + 1;
			while (line > 0 ? line < range[1] : range[0] < range[1]) {
				found.codeLines.add(line);
				line = text.indexOf("\n", line) + 1;
				if (!line) break;
			}
		}
	}
	return found;
}

/**
 * Whether the text may hold tables, or null if one would be too big to look
 * through: every line from a header down is a row, with pipes or without.
 */
function tablesIn(text: string) {
	const lines = text.split(/\r\n?|\n/);
	const divider = lines.findIndex(
		(line) =>
			/^[>|: \t-]+$/.test(line) && line.includes("-") && /[|:]/.test(line),
	);
	if (divider < 0) return false;
	let widest = 0;
	for (const line of lines) widest = Math.max(widest, line.split("|").length);
	const rows = lines.length - Math.max(0, divider - 1);
	return widest * rows > MAX_CELLS ? null : true;
}

/** List and quote markers opened on a line after its first, over all lines. */
function nestedMarkers(text: string) {
	const prefixes = /^(?:[ \t]*(?:>|(?:[-+*]|\d{1,9}[.)])(?=[ \t])))+/gm;
	let nested = 0;
	for (const [prefix] of text.matchAll(prefixes))
		nested += (prefix.match(/>|[-+*]|\d+[.)]/g)?.length ?? 1) - 1;
	return nested;
}

/** Whether a position is in one of the ranges, asked in rising order. */
function within(ranges: [number, number][]) {
	let next = 0;
	return (index: number) => {
		while (next < ranges.length && (ranges[next]?.[1] ?? 0) <= index) next++;
		return next < ranges.length && (ranges[next]?.[0] ?? 0) <= index;
	};
}

/**
 * The text as words and tags, or null if there is too much to draw. `say` is
 * for words going somewhere other than markdown.
 */
export function parse(
	text: string,
	say = literal,
	/** A link's words are read without asking where code is. */
	markdown = true,
): Node[] | null {
	if (!/<\/?[A-Za-z]/.test(text)) return [text];
	const tabled = markdown && tablesIn(text);
	if (tabled === null || (markdown && nestedMarkers(text) > MAX_NESTED))
		return null;
	const { code, tables, indented, codeLines } = shapes(
		markdown ? text : "",
		tabled === true,
	);
	const inCode = within(code);
	/** Asked about rows, which run ahead of the scan. */
	const rowInCode = within(code);
	const inTable = within(tables);
	const inIndented = within(indented);
	const root: Element = { name: "", attributes: {}, children: [] };
	const open: (Element & { written: string })[] = [];
	const counts = new Map<string, number>();
	const budget = { left: text.length * 8 };
	let tags = 0;
	/** A block tag has split the text, and whether a list has begun since. */
	let cut = false;
	let listed = false;
	const inside = () => open.at(-1) ?? root;
	const add = (node: Node) => {
		if (node === "") return;
		const { children } = inside();
		if (!open.length) {
			if (typeof node !== "string") {
				cut = true;
				listed = false;
			} else listed ||= ITEM.test(node);
		}
		const last = children.at(-1);
		if (typeof node === "string" && typeof last === "string")
			children[children.length - 1] = last + node;
		else children.push(node);
	};
	const put = (element: Element) => add(inline(element, say) ?? element);
	/** A tag that never closed goes back to being text, its contents beside it. */
	const undo = () => {
		const { name, written, children } = open.pop() as (typeof open)[number];
		counts.set(name, (counts.get(name) as number) - 1);
		add(written);
		for (const child of children) add(child);
	};
	/** Whether the line at a position has a pipe, looked up once a line. */
	let lineEnd = -1;
	let hasPipe = false;
	/** In that row, the closing tags not yet spoken for, and the tags open. */
	const closers = new Map<string, number>();
	const opened = new Map<string, number>();
	const piped = (index: number) => {
		if (index > lineEnd) {
			const from = text.lastIndexOf("\n", index) + 1;
			const to = text.indexOf("\n", index);
			lineEnd = to < 0 ? text.length : to;
			const line = text.slice(from, lineEnd);
			hasPipe = line.includes("|");
			closers.clear();
			opened.clear();
			for (const found of line.matchAll(/<\/([A-Za-z][\w-]*)\s*>/g)) {
				const [, name = ""] = found;
				if (!rowInCode(from + found.index))
					closers.set(name, (closers.get(name) ?? 0) + 1);
			}
		}
		return hasPipe;
	};
	let done = 0;
	/**
	 * The text before a tag. A tag cuts a list in two, and the rest of an item
	 * would then be taken for code by its indent alone.
	 */
	const before = (to?: number) => {
		const chunk = text.slice(done, to);
		if (open.length || !cut || listed) return chunk;
		const first = /^(?:[ \t]*\n)*/.exec(chunk)?.[0].length ?? 0;
		const spaces = /^[ \t]*/.exec(chunk.slice(first))?.[0] ?? "";
		// Spaces midway through a line are only spaces.
		const starts = first || typeof root.children.at(-1) !== "string";
		const deep = spaces.replaceAll("\t", "    ").length >= 4;
		return deep && starts && !codeLines.has(done + first)
			? chunk.slice(0, first) + chunk.slice(first + spaces.length)
			: chunk;
	};
	const scan = new RegExp(NEXT);
	for (let found = scan.exec(text); found; found = scan.exec(text)) {
		const [whole, fence, ticks] = found;
		const start = found.index + whole.length - (fence ?? ticks ?? whole).length;
		if (inCode(start)) continue;
		// An indented block is code outside every tag. Inside one the indent is the
		// tag's, and markdown's word for what is code there can't be taken.
		if (inIndented(start)) {
			if (!open.length) continue;
			if (fence || ticks) {
				const mark = (fence ?? ticks) as string;
				const end = new RegExp(
					fence ? `^[ \\t]*${mark}${mark[0]}*[ \\t]*$` : `(?<!\`)${mark}(?!\`)`,
					"gm",
				);
				end.lastIndex = found.index + whole.length;
				const close = end.exec(text);
				if (close) scan.lastIndex = close.index + close[0].length;
				else if (fence) scan.lastIndex = text.length;
				continue;
			}
		}
		if (fence || ticks) continue;
		if (whole === "{") {
			if (!open.length) continue;
			const read = expression(text, start, budget);
			if (!read || read.broken) continue;
			const source = text.slice(start + 1, read.end);
			const alone = /^\s*(["'`])(?:(?!\1)[^\\])*\1\s*$/.test(source);
			// Braces are prose unless they are surely code: words matter more.
			if (!alone && !SURELY_CODE.test(source)) continue;
			add(before(start));
			if (alone) add(say(source.trim().slice(1, -1)));
			else {
				const value = wordsIn(source, true).join(" · ");
				add({ name: "Expression", attributes: { value }, children: [] });
			}
			done = scan.lastIndex = read.end + 1;
			continue;
		}
		const tag = readTag(text, start, budget);
		if (!tag || !KNOWN.has(tag.name)) continue;
		const { closing, name, attributes, selfClosing } = tag;
		// A block in a table's row would break the table apart.
		if (inTable(start) && !IN_A_LINE.has(name) && piped(start)) {
			// A tag that opens and closes in the row reads as its words.
			const open = opened.get(name) ?? 0;
			const close = closers.get(name) ?? 0;
			if (RAW.has(name)) continue;
			if (closing) {
				if (!open) continue;
				opened.set(name, open - 1);
			} else if (!selfClosing) {
				if (!close) continue;
				closers.set(name, close - 1);
				opened.set(name, open + 1);
			}
			const said = READABLE.flatMap((word) => attributes[word] || []);
			// What follows straight on is another word, not the end of this one.
			const joined =
				said.length &&
				/^(?:[\p{L}\p{N}*_`[]|<\w)/u.test(text.slice(tag.end, tag.end + 2));
			add(text.slice(done, start) + say(said.join(" ")) + (joined ? " " : ""));
			done = scan.lastIndex = tag.end;
			continue;
		}
		if (++tags > MAX_TAGS) return null;
		const element = { name, attributes, children: [] as Node[] };
		let { end } = tag;
		if (closing) {
			if (!counts.get(name)) continue;
			add(before(start));
			while (inside().name !== name) undo();
			counts.set(name, (counts.get(name) as number) - 1);
			put(open.pop() as Element);
		} else if (selfClosing) {
			add(before(start));
			put(element);
		} else if (RAW.has(name)) {
			const close = text.indexOf(`</${name}>`, end);
			if (close < 0) continue;
			const held = text.slice(end, close);
			const read =
				name === "Link" ? parse(held, (words) => words, false) : null;
			add(before(start));
			put({ ...element, children: read ?? [held] });
			end = close + name.length + 3;
		} else {
			add(before(start));
			if (open.length >= MAX_DEPTH) return null;
			open.push({ ...element, written: text.slice(start, end) });
			counts.set(name, (counts.get(name) ?? 0) + 1);
		}
		done = scan.lastIndex = end;
	}
	add(before());
	while (open.length) undo();
	return root.children;
}
