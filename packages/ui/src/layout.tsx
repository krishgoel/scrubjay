/**
 * The layout tags ChatGPT writes in its answers, drawn with the app's own styles.
 * The text is a stranger's: nothing is evaluated, no attribute reaches the page,
 * and what isn't understood stays as the text it is.
 */

interface Element {
	name: string;
	attributes: Record<string, string>;
	children: Node[];
}
type Node = string | Element;

/** Read as they are: what is inside is not markdown. */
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
	...["divider", "text", "title", "caption", "label", "badge", "Entity"],
	...["Cite", "MemoryCite", "FileCite", "icon", "AsyncImage"],
	...["AsyncImageGroup", "WritingBlock", "radio", "slider", "button"],
	...["checkbox", "input", "Rating", "segmented", "select", "video", "source"],
]);
/** Controls and pictures there is no drawing: a line stands for each. */
const STANDS_FOR: Record<string, string> = {
	svg: "Drawing",
	Chart: "Chart",
	MapWidgetV2: "Map",
	MapWidgetV3: "Map",
	radio: "Choice",
	slider: "Slider",
	button: "Button",
	checkbox: "Checkbox",
	input: "Input",
	Rating: "Rating",
	segmented: "Choice",
	select: "Choice",
	video: "Video",
	source: "Source",
};
/** Attributes whose value is something to read. */
const READABLE = ["title", "label", "value", "caption", "alt", "placeholder"];
const MAX_DEPTH = 20;

/** A code fence, a run of backticks, or the start of a tag. */
const NEXT = /^[ \t]*(`{3,}|~{3,})|(`+)|<(?=\/?[A-Za-z])/gm;
// No part can run past a `<`, so one that never closes costs one short look.
const TAG =
	/<(\/?)([A-Za-z][A-Za-z0-9]*)((?:\s+[A-Za-z][\w-]*(?:=(?:"[^"<]*"|'[^'<]*'|\{[^{}<]*\}|[^\s"'{}<>/=]+))?)*)\s*(\/?)>/y;
const ATTRIBUTE =
	/([A-Za-z][\w-]*)(?:=(?:"([^"]*)"|'([^']*)'|\{([^{}]*)\}|([^\s"'{}<>/=]+)))?/g;

function attributesOf(written: string) {
	const found: Record<string, string> = Object.create(null);
	// `a={"x"}` says x.
	for (const [, name = "", a, b, c, d] of written.matchAll(ATTRIBUTE))
		found[name] =
			a ?? b ?? c?.replace(/^\s*(["'])(.*)\1\s*$/s, "$2") ?? d ?? "";
	return found;
}

/** A value as words, which markdown must not read as anything else. */
const literal = (value: string) =>
	value.replace(/\s+/g, " ").replace(/[\\`*_[\]<>#|~!&]/g, "\\$&");
const withoutTags = (text: string) => text.replace(/<[^<>]*>/g, " ");
/** Every word in what a tag holds, however it is wrapped. */
function wordsOf(nodes: Node[]): string {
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
		const apart = element
			? /[^\s([/'"-]$/.test(all) && !/^[/'.,;:!?)\]]/.test(words)
			: tagged && /[^\s([/-]$/.test(all) && /^[\p{L}\p{N}\p{Sc}]/u.test(words);
		all += apart ? ` ${words}` : words;
		tagged = element;
	}
	return all;
}

/** What stands in a line of text for a tag that belongs inside one. */
function inline({ name, attributes, children }: Element) {
	if (name === "Entity")
		return literal(attributes.value ?? wordsOf(children).trim());
	if (name === "Link") {
		const to = attributes.href ?? attributes.url ?? "";
		const said = literal(
			withoutTags(wordsOf(children)).trim() || attributes.label || to,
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

/** How far a line is indented; a tab counts as four. */
const indent = (line: string) =>
	(/^[ \t]*/.exec(line)?.[0] ?? "").replaceAll("\t", "    ").length;

/**
 * Where the lines of indented code start. Under a list item the same indent is
 * more of the item.
 */
function codeLines(text: string) {
	const found = new Set<number>();
	let at = 0;
	/** The column a list item's own text starts at, or 0 outside a list. */
	let listed = 0;
	let may = true;
	for (const line of text.split("\n")) {
		if (!line.trim()) may = true;
		else if (may && indent(line) >= listed + 4) found.add(at);
		else {
			const item = /^ *(?:[-+*]|\d{1,9}[.)])[ \t]+/.exec(line);
			// Four spaces in, a marker starts a list only inside one.
			if (item && (listed || indent(line) < 4)) listed = item[0].length;
			else if (/^\S/.test(line)) listed = 0;
			// Code may follow a heading with no blank line.
			may = /^ {0,3}#{1,6}[ \t]/.test(line);
		}
		at += line.length + 1;
	}
	return found;
}

/** The text as words and tags, or null if it nests too deep to draw. */
export function parse(text: string): Node[] | null {
	const root: Element = { name: "", attributes: {}, children: [] };
	const open: (Element & { written: string })[] = [];
	const counts = new Map<string, number>();
	const unclosed = new Set<string>();
	const inside = () => open.at(-1) ?? root;
	const add = (node: Node) => {
		const { children } = inside();
		const last = children.at(-1);
		if (typeof node === "string" && typeof last === "string")
			children[children.length - 1] = last + node;
		else if (node !== "") children.push(node);
	};
	const put = (element: Element) => add(inline(element) ?? element);
	/** A tag that never closed goes back to being text, its contents beside it. */
	const undo = () => {
		const { name, written, children } = open.pop() as (typeof open)[number];
		counts.set(name, (counts.get(name) as number) - 1);
		add(written);
		for (const child of children) add(child);
	};
	const scan = new RegExp(NEXT);
	const code = codeLines(text);
	let done = 0;
	/**
	 * The text before a tag. A tag cuts a list in two, and the rest of an item
	 * would then be taken for code by its indent alone. Text that has since
	 * started a list of its own is not cut.
	 */
	const before = (to?: number) => {
		const chunk = text.slice(done, to);
		if (open.length) return chunk;
		const first = /^(?:[ \t]*\n)*/.exec(chunk)?.[0].length ?? 0;
		const spaces = /^[ \t]*/.exec(chunk.slice(first))?.[0] ?? "";
		const last = root.children.at(-1);
		const cut =
			root.children.some((node) => typeof node !== "string") &&
			!(
				typeof last === "string" && /^ *(?:[-+*]|\d{1,9}[.)])[ \t]/m.test(last)
			);
		// Spaces midway through a line are only spaces.
		const starts = first || typeof last !== "string";
		return indent(spaces) >= 4 && starts && cut && !code.has(done + first)
			? chunk.slice(0, first) + chunk.slice(first + spaces.length)
			: chunk;
	};
	for (let found = scan.exec(text); found; found = scan.exec(text)) {
		const [whole, fence, ticks] = found;
		if (fence || ticks) {
			// Code is left as written: to the matching run, or a fence to the end.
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
		// Outside every tag, an indented block is code.
		const line = text.lastIndexOf("\n", found.index) + 1;
		if (!open.length && code.has(line)) continue;
		TAG.lastIndex = found.index;
		const tag = TAG.exec(text);
		if (!tag) continue;
		const [written, closing, name = "", rest = "", selfClosing] = tag;
		if (!KNOWN.has(name)) continue;
		const element = { name, attributes: attributesOf(rest), children: [] };
		let end = found.index + written.length;
		if (closing) {
			if (rest || selfClosing || !counts.get(name)) continue;
			add(before(found.index));
			while (inside().name !== name) undo();
			counts.set(name, (counts.get(name) as number) - 1);
			put(open.pop() as Element);
		} else if (selfClosing) {
			add(before(found.index));
			put(element);
		} else if (RAW.has(name)) {
			if (unclosed.has(name)) continue;
			const close = text.indexOf(`</${name}>`, end);
			if (close < 0) {
				unclosed.add(name);
				continue;
			}
			add(before(found.index));
			put({ ...element, children: [text.slice(end, close)] });
			end = close + name.length + 3;
		} else {
			add(before(found.index));
			if (open.length >= MAX_DEPTH) return null;
			open.push({ ...element, written });
			counts.set(name, (counts.get(name) ?? 0) + 1);
		}
		done = scan.lastIndex = end;
	}
	add(before());
	while (open.length) undo();
	return root.children;
}

/** Without the indent the tags gave it, which markdown would take for code. */
function dedent(text: string) {
	const lines = text.split("\n");
	const indents = lines
		.slice(1)
		.filter((line) => line.trim())
		.map((line) => line.length - line.trimStart().length);
	const by = indents.length ? Math.min(...indents) : 0;
	return lines
		.map((line, i) => (i ? line.slice(by) : line.trimStart()))
		.join("\n")
		.trim();
}

const GAPS: Record<string, string> = {
	"0": "gap-0",
	"1": "gap-1",
	"2": "gap-2",
	"3": "gap-3",
	"4": "gap-4",
};
const COLOURS: Record<string, string> = {
	success: "text-success",
	warning: "text-(--speaker-5)",
	danger: "text-danger-text",
	info: "text-accent-text",
	secondary: "text-secondary",
};
const pick = (from: Record<string, string>, key: string | undefined) =>
	key !== undefined && Object.hasOwn(from, key) ? from[key] : undefined;
const STYLES: Record<string, string> = {
	title: "text-[15px] font-medium",
	caption: "text-[12px] text-secondary",
	label: "text-[12px] font-medium",
	badge: "inline-block self-start rounded bg-surface px-1.5 text-[12px]",
	text: "",
};
const quiet = "text-[12px] text-tertiary";

export function Layout({
	nodes,
	draw,
	nested = false,
}: {
	/** Inside a tag, where the indent is the tag's and not markdown's. */
	nested?: boolean;
	nodes: Node[];
	/** Markdown, as everywhere else. */
	draw: (text: string) => React.ReactNode;
}) {
	return nodes.map((node, index) => {
		// The list never changes, so its place in it is its name.
		const key = index;
		if (typeof node === "string") {
			const said = nested
				? dedent(node)
				: node.replace(/^(?:[ \t]*\n)+/, "").trimEnd();
			return said ? <div key={key}>{draw(said)}</div> : null;
		}
		const { name, attributes, children } = node;
		const inner = <Layout nodes={children} draw={draw} nested />;
		const says = READABLE.flatMap((word) => attributes[word] || []);
		const lines = says.map((said) => <div key={said}>{said}</div>);
		const gap = pick(GAPS, attributes.gap) ?? "gap-2";
		const colour = pick(COLOURS, attributes.color) ?? "";
		if (name === "divider") return <hr key={key} className="border-line" />;
		if (name === "spacer") return <span key={key} className="flex-1" />;
		if (name === "AsyncImage")
			return (
				<div key={key} className={quiet}>
					Image: {attributes.query ?? attributes.alt ?? says.join(", ")}
					{inner}
				</div>
			);
		const stands = pick(STANDS_FOR, name);
		if (stands) {
			const within = RAW.has(name) ? (
				<div>{withoutTags(children.join("")).trim()}</div>
			) : (
				inner
			);
			return (
				<div key={key} className={quiet}>
					<div>{stands}, see the original</div>
					{lines}
					{within}
				</div>
			);
		}
		if (name === "math" || name === "CodeBlock") {
			const code = children.join("") || attributes.code || says.join("\n");
			return name === "math" ? (
				<code key={key}>{code.trim()}</code>
			) : (
				<pre key={key}>
					<code>{dedent(code)}</code>
				</pre>
			);
		}
		const style = pick(STYLES, name);
		if (style !== undefined)
			return (
				<div key={key} className={`${style} ${colour}`}>
					{lines}
					{inner}
				</div>
			);
		const shape =
			name === "row"
				? "flex flex-row flex-wrap items-center"
				: name === "grid"
					? "grid grid-cols-[repeat(auto-fit,minmax(10rem,1fr))]"
					: name === "card" || name === "WritingBlock"
						? "flex flex-col rounded-lg bg-surface px-3 py-2.5"
						: "flex flex-col";
		return (
			<div key={key} className={`min-w-0 ${shape} ${gap}`}>
				{lines}
				{inner}
			</div>
		);
	});
}
