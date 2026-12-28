/**
 * Draws the layout tags of a ChatGPT answer in the app's own styles. No
 * attribute reaches the page.
 */
import { Fragment } from "react";
import { READABLE, wordsIn } from "./scan.ts";
import type { Element, Node } from "./tags.ts";

/** Controls and pictures there is no drawing: a line stands for each. */
const STANDS_FOR: Record<string, string> = {
	svg: "Drawing",
	Chart: "Chart",
	MapWidgetV2: "Map",
	MapWidgetV3: "Map",
	radio: "Choice",
	"radio-group": "Choice",
	"segmented-control": "Choice",
	slider: "Slider",
	button: "Button",
	checkbox: "Checkbox",
	input: "Input",
	Rating: "Rating",
	segmented: "Choice",
	select: "Choice",
	video: "Video",
	source: "Source",
	Expression: "Interactive part",
};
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

const ALIGN: Record<string, string> = {
	left: "text-left",
	center: "text-center",
	right: "text-right",
	end: "text-right",
};

/** A code block's own indents, less what the tag around it added. */
function codeOf(code: string) {
	if (!/^[ \t]*\n/.test(code)) return code.trimEnd();
	const lines = code
		.replace(/^(?:[ \t]*\n)+/, "")
		.trimEnd()
		.split("\n");
	const by = lines.reduce(
		(least, line) =>
			line.trim()
				? Math.min(least, line.length - line.trimStart().length)
				: least,
		Number.POSITIVE_INFINITY,
	);
	return lines.map((line) => line.slice(by)).join("\n");
}

interface Drawing {
	/** Markdown, as everywhere else. In a table's cell, `<br>` breaks the line. */
	draw: (text: string, cell: boolean) => React.ReactNode;
	/** The table cells that may still be drawn. */
	cells: number;
}

const isRow = (node: Node) =>
	typeof node !== "string" && node.name === "table-row";
const filled = (node: Node) => typeof node !== "string" || node.trim() !== "";

/**
 * A table of `table-row` and `table-cell`, or null if it is not one. Whatever is
 * loose in it gets a row or a cell of its own.
 */
function table({ children }: Element, drawing: Drawing) {
	if (!children.some(isRow)) return null;
	const rows = children
		.filter(filled)
		.map((row) =>
			typeof row !== "string" && row.name === "table-row"
				? row.children.filter(filled)
				: [row],
		);
	const widest = rows.reduce((most, row) => Math.max(most, row.length), 0);
	if (widest * rows.length > drawing.cells) return null;
	drawing.cells -= widest * rows.length;
	return (
		<div className="overflow-x-auto">
			<table>
				<tbody>
					{rows.map((row, y) => (
						// The list never changes, so its place in it is its name.
						// biome-ignore lint/suspicious/noArrayIndexKey: as above
						<tr key={y}>
							{row.map((cell, x) => {
								const own =
									typeof cell !== "string" && cell.name === "table-cell";
								return (
									<td
										// biome-ignore lint/suspicious/noArrayIndexKey: as above
										key={x}
										colSpan={row.length === 1 ? widest : undefined}
										className={
											own ? pick(ALIGN, cell.attributes.align) : undefined
										}
									>
										{layout(own ? cell.children : [cell], drawing, true, true)}
									</td>
								);
							})}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

/** A plain function, so that what is drawn is counted once for each drawing. */
export function layout(
	nodes: Node[],
	drawing: Drawing,
	/** Inside a tag, where the indent is the tag's and not markdown's. */
	nested = false,
	cell = false,
): React.ReactNode[] {
	return nodes.map((node, index) => {
		// The list never changes, so its place in it is its name.
		const key = index;
		if (typeof node === "string") {
			const said = nested
				? dedent(node)
				: node.replace(/^(?:[ \t]*\n)+/, "").trimEnd();
			return said ? <div key={key}>{drawing.draw(said, cell)}</div> : null;
		}
		const { name, attributes, children } = node;
		const inner = () => layout(children, drawing, true, cell);
		const says = [
			...new Set(READABLE.flatMap((word) => attributes[word] || [])),
		];
		const lines = says.map((said) => <div key={said}>{said}</div>);
		const gap = pick(GAPS, attributes.gap) ?? "gap-2";
		const colour = pick(COLOURS, attributes.color) ?? "";
		if (name === "divider" || name === "spacer") {
			const mark =
				name === "divider" ? (
					<hr className="border-line" />
				) : (
					<span className="flex-1" />
				);
			return says.length || children.length ? (
				<div key={key}>
					{mark}
					{lines}
					{inner()}
				</div>
			) : (
				<Fragment key={key}>{mark}</Fragment>
			);
		}
		if (name.startsWith("AsyncImage") && says.length)
			return (
				<div key={key} className={quiet}>
					Image: {says.join(", ")}
					{inner()}
				</div>
			);
		const stands = pick(STANDS_FOR, name);
		if (stands)
			return (
				<div key={key} className={quiet}>
					<div>{stands}, see the original</div>
					{lines}
					{/svg|Chart|MapWidget/.test(name) ? (
						<div>{wordsIn(children.join("")).join(" · ")}</div>
					) : (
						inner()
					)}
				</div>
			);
		if (name === "math" || name === "CodeBlock") {
			const held = children.join("");
			const code = held || attributes.code || "";
			// What else it says goes above it.
			const above = says.filter((said) => said !== code);
			return (
				<div key={key}>
					{above.map((said) => (
						<div key={said} className={quiet}>
							{said}
						</div>
					))}
					{name === "math" ? (
						<code>{code.trim()}</code>
					) : (
						<pre>
							<code>{codeOf(code)}</code>
						</pre>
					)}
				</div>
			);
		}
		if (name === "table") {
			const drawn = table(node, drawing);
			if (drawn)
				return (
					<div key={key}>
						{lines}
						{drawn}
					</div>
				);
		}
		const style = pick(STYLES, name);
		if (style !== undefined)
			return (
				<div key={key} className={`${style} ${colour}`}>
					{lines}
					{inner()}
				</div>
			);
		const shape =
			name === "row" || name === "table-row"
				? "flex flex-row flex-wrap items-center"
				: name === "grid"
					? "grid grid-cols-[repeat(auto-fit,minmax(10rem,1fr))]"
					: name === "card" || name === "WritingBlock"
						? "flex flex-col rounded-lg bg-surface px-3 py-2.5"
						: name === "list-item"
							? "ml-4 list-item list-disc"
							: "flex flex-col";
		return (
			<div key={key} className={`min-w-0 ${shape} ${gap}`}>
				{lines}
				{inner()}
			</div>
		);
	});
}
