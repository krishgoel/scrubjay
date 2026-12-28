/**
 * Reads the layout tags ChatGPT writes in its answers. The text is a
 * stranger's: nothing is evaluated, and what isn't understood stays as text.
 * Every scan is bounded, so no input takes more than a few passes over it.
 */

import { parse as markdownParser, postprocess, preprocess } from "micromark";
import { gfmTable } from "micromark-extension-gfm-table";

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
/** Attributes whose value is something to read. */
export const READABLE = [
	...["title", "label", "value", "caption", "alt", "placeholder"],
	...["query", "data", "options"],
];
const MAX_DEPTH = 20;
const MAX_TAGS = 3000;
/** The most one attribute value or expression may hold. */
const MAX_VALUE = 20_000;

/** A code fence, a run of backticks, the start of a tag, or of an expression. */
const NEXT = /^[ \t]*(`{3,}|~{3,})|(`+)|<(?=\/?[A-Za-z])|\{/gm;
const OPEN = /<(\/?)([A-Za-z][A-Za-z0-9-]*)/y;
const SPACE = /\s*/y;
const NAME = /[A-Za-z][\w-]*/y;
const UNQUOTED = /[^\s"'{}<>/=]+/y;
/** How code starts, as against braces that are only written. */
const LOOKS_LIKE_CODE =
	/\{\s*(?:\[|\(|["'`]|\/\*|[A-Za-z_$][\w$]*(?:\??\.[\w$]+)*\s*(?:\(|&&|\|\||\?)|[^{}]*=>)/y;
/** Tags that stand in a line of text, and so cut nothing. */
const IN_A_LINE = new Set([
	...["Entity", "Link", "Cite", "MemoryCite", "FileCite", "icon"],
]);
/** A string, ending on its own line. */
const STRING = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/y;
const STRING_ALONE = /\{\s*(["'])((?:(?!\1)[^\\\n{}<])*)\1\s*\}/y;
/** A line that starts a list item. */
const ITEM = /^ *(?:[-+*]|\d{1,9}[.)])[ \t]/m;

const at = (pattern: RegExp, text: string, index: number) => {
	pattern.lastIndex = index;
	return pattern.exec(text);
};

/** How much looking ahead is left, shared so that the whole stays linear. */
interface Budget {
	left: number;
}

/**
 * Where the `{` at `from` closes, and the words written in strings on the way.
 * Null if it never does.
 */
function expression(text: string, from: number, budget: Budget) {
	const limit = Math.min(text.length, from + MAX_VALUE, from + budget.left);
	const open: string[] = [];
	const said: string[] = [];
	let start = 0;
	let i = from;
	let end = -1;
	for (; i < limit && end < 0; i++) {
		const c = text[i] as string;
		const inside = open.at(-1);
		if (inside === '"' || inside === "'" || inside === "`") {
			if (c === "\\") i++;
			else if (c === inside) {
				open.pop();
				const word = text.slice(start, i).replace(/\$\{[^{}]*\}/g, " ");
				// A key, or the value behind a label, is not something to read.
				const before = text.slice(Math.max(0, start - 12), start - 1);
				const key =
					/[{,]\s*$/.test(before) && /^\s*:/.test(text.slice(i + 1, i + 8));
				if (/\p{L}|\p{N}/u.test(word) && !key)
					if (!/\b(?:value|key|id)["']?\s*:\s*$/.test(before)) said.push(word);
			} else if (inside === "`" && c === "$" && text[i + 1] === "{") {
				open.push("{");
				i++;
			} else if (c === "\n" && inside !== "`") open.pop();
		} else if (c === "{") open.push(c);
		else if (c === "}") {
			open.pop();
			if (!open.length) end = i;
		} else if (
			(c === '"' || c === "'" || c === "`") &&
			// After a letter it is an apostrophe.
			!/[\p{L}\p{N}]/u.test(text[i - 1] as string)
		) {
			open.push(c);
			start = i + 1;
		}
	}
	budget.left -= i - from;
	return end < 0 ? null : { end, said };
}

/** The tag that starts at `from`, if one does. */
function readTag(text: string, from: number, budget: Budget) {
	const head = at(OPEN, text, from);
	if (!head) return null;
	const [, closing, name = ""] = head;
	const attributes: Record<string, string> = Object.create(null);
	let i = OPEN.lastIndex;
	let written = false;
	for (;;) {
		at(SPACE, text, i);
		const spaced = SPACE.lastIndex > i;
		i = SPACE.lastIndex;
		const selfClosing = text.startsWith("/>", i);
		if (selfClosing || text[i] === ">") {
			if (closing && (written || selfClosing)) return null;
			const end = i + (selfClosing ? 2 : 1);
			return { closing, name, attributes, selfClosing, end };
		}
		const key = spaced ? at(NAME, text, i)?.[0] : undefined;
		if (!key) return null;
		written = true;
		i += key.length;
		attributes[key] = "";
		if (text[i] !== "=") continue;
		const mark = text[++i];
		if (mark === '"' || mark === "'") {
			if (budget.left <= 0) return null;
			const close = text.indexOf(mark, i + 1);
			budget.left -= (close < 0 ? text.length : close) - i;
			if (close < 0 || close - i > MAX_VALUE) return null;
			attributes[key] = text.slice(i + 1, close);
			i = close + 1;
		} else if (mark === "{") {
			const found = expression(text, i, budget);
			if (!found) return null;
			// A number says itself; anything else says only its strings.
			const code = text.slice(i + 1, found.end).trim();
			attributes[key] = /^(-?[\d.]+|true|false)$/.test(code)
				? code
				: found.said.join(", ");
			i = found.end + 1;
		} else {
			const value = at(UNQUOTED, text, i)?.[0];
			if (!value) return null;
			attributes[key] = value;
			i += value.length;
		}
	}
}

/**
 * The words in a drawing or in code: what stands between tags, what their
 * attributes say to be read and, in code, its strings. The rest is left out.
 */
export function wordsIn(source: string, isCode = false): string[] {
	const found: string[] = [];
	const budget = { left: source.length * 8 };
	/** Where we are: among words, or in code until its brace closes. */
	const frames: ("words" | "code")[] = [isCode ? "code" : "words"];
	let from = 0;
	const keep = (to: number) => {
		const word = source.slice(from, to).trim();
		if (frames.at(-1) === "words" && word) found.push(word);
	};
	const mark = /<(?=\/?[A-Za-z])|[{}"'`]/g;
	for (let next = mark.exec(source); next; next = mark.exec(source)) {
		const [c] = next;
		const i = next.index;
		const code = frames.at(-1) === "code";
		if (c === "<") {
			const tag = readTag(source, i, budget);
			if (!tag) continue;
			keep(i);
			for (const word of READABLE) {
				const said = tag.attributes[word];
				if (said) found.push(said);
			}
			if (tag.closing) {
				if (frames.length > 1) frames.pop();
			} else if (!tag.selfClosing) frames.push("words");
			from = mark.lastIndex = tag.end;
		} else if (c === "{") {
			keep(i);
			// A string alone in braces is just words.
			const alone = !code && at(STRING_ALONE, source, i);
			if (alone) {
				found.push(alone[2] as string);
				mark.lastIndex = STRING_ALONE.lastIndex;
			} else frames.push("code");
			from = mark.lastIndex;
		} else if (c === "}") {
			if (!code || frames.length === 1) continue;
			frames.pop();
			from = mark.lastIndex;
		} else if (code && !/[\p{L}\p{N}]/u.test(source[i - 1] ?? "")) {
			const string = at(STRING, source, i);
			if (!string) continue;
			const word = string[0].slice(1, -1);
			// Strings in a drawing's code are mostly colours and sizes.
			if (
				isCode &&
				/\p{L}/u.test(word) &&
				!/^\s*:/.test(source.slice(STRING.lastIndex, STRING.lastIndex + 8))
			)
				found.push(word);
			mark.lastIndex = STRING.lastIndex;
		}
	}
	keep(source.length);
	return found;
}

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
					wordsOf(node.children),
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
	text.replace(/<\/?([A-Za-z][\w-]*)[^<>]*>/g, (tag, name) =>
		KNOWN.has(name) ? " " : tag,
	);

/**
 * Where markdown itself says there is code, and tables. Only the block shapes
 * and code spans are read, which is quick whatever the text.
 */
function shapes(text: string) {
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
			gfmTable(),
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
export function parse(text: string, say = literal): Node[] | null {
	if (!/<\/?[A-Za-z]/.test(text)) return [text];
	const { code, tables, indented, codeLines } = shapes(text);
	const inCode = within(code);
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
			for (const [, name = ""] of line.matchAll(/<\/([A-Za-z][\w-]*)\s*>/g))
				closers.set(name, (closers.get(name) ?? 0) + 1);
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
			// Between tags, code is what would have drawn something.
			if (!open.length || !at(LOOKS_LIKE_CODE, text, start)) continue;
			const read = expression(text, start, budget);
			if (!read) continue;
			const source = text.slice(start + 1, read.end);
			add(before(start));
			if (/^\s*(["'`])(?:(?!\1)[^\\])*\1\s*$/.test(source))
				add(say(source.trim().slice(1, -1)));
			else if (!/^\s*\/\*(?:(?!\*\/)[\s\S])*\*\/\s*$/.test(source)) {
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
			add(text.slice(done, start) + say(said.join(" ")));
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
			const read = name === "Link" ? parse(held, (words) => words) : null;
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
