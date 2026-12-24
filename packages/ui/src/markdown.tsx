import Markdown, { type Components, type Options } from "react-markdown";

/** The parser's time grows with the square of some inputs, so longer text stays plain. */
const MAX_FORMATTED = 20_000;
/** Twenty quote or list markers on one line stall the parser at any length. */
const DEEPLY_NESTED = /^(?:[ \t]*(?:>|[-+*]|\d{1,9}[.)])){20}/m;

/** Deeper trees than this overflow the stack while being drawn. */
const MAX_DEPTH = 100;

/** Only web and mail addresses become links. Anything else could act inside the window. */
function destination(address: string) {
	let url: URL;
	try {
		url = new URL(address);
	} catch {
		return null;
	}
	if (url.protocol === "http:" || url.protocol === "https:")
		return { href: url.href, where: url.host };
	// `?bcc=` and the like would add recipients that are never shown.
	const oneRecipient =
		url.protocol === "mailto:" && !url.search && url.pathname.includes("@");
	return oneRecipient ? { href: url.href, where: url.pathname } : null;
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
				className="text-accent underline"
			>
				<bdi>{children}</bdi>
			</a>
			<span className="text-tertiary">
				{" "}
				(<bdi>{to.where}</bdi>)
			</span>
		</>
	);
}

const components: Components = {
	a: ({ href, children }) => (
		<ExternalLink href={href ?? ""}>{children}</ExternalLink>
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
	children?: Node[];
}

/** Words on a code fence's opening line are not shown by default. */
function showFenceText(node: Node, depth = 0) {
	if (depth > MAX_DEPTH) throw new RangeError("Nested too deeply");
	if (node.type === "code" && (node.meta || !node.value)) {
		node.value = [node.lang, node.meta, node.value && `\n${node.value}`]
			.filter(Boolean)
			.join(" ");
	}
	for (const child of node.children ?? []) showFenceText(child, depth + 1);
}

/** Markdown hides some of what was written. This keeps it all on screen. */
function keepEverything(this: unknown) {
	// A line like `[Ana]: yes` would be taken as a link definition and vanish.
	const data = (this as { data(): { micromarkExtensions?: unknown[] } }).data();
	data.micromarkExtensions ??= [];
	data.micromarkExtensions.push({ disable: { null: ["definition"] } });
	return (tree: Node) => showFenceText(tree);
}

const options: Options = {
	components,
	remarkPlugins: [keepEverything],
	// The default blanks addresses it dislikes. `destination` decides instead.
	urlTransform: (url) => url,
};

const plain = (text: string) => <p className="whitespace-pre-wrap">{text}</p>;

/** Markdown from anywhere. Raw HTML is shown as text, never parsed. */
export function SafeMarkdown({ text }: { text: string }) {
	let body = plain(text);
	if (text.length <= MAX_FORMATTED && !DEEPLY_NESTED.test(text)) {
		try {
			// Called directly (it uses no hooks) so that a failure is caught here.
			body = Markdown({ ...options, children: text });
		} catch {
			// Nested too deeply to draw. `body` stays plain.
		}
	}
	return <div className="markdown selectable break-words">{body}</div>;
}
