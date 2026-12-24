import Markdown, { type Components } from "react-markdown";

/** Past this, parsing could stall the window, so the text is shown as written. */
const MAX_FORMATTED = 50_000;

/** Only web and mail addresses become links. Anything else could act inside the window. */
function destination(href: string) {
	try {
		const url = new URL(href);
		if (url.protocol === "http:" || url.protocol === "https:") return url.host;
		return url.protocol === "mailto:" ? url.pathname : null;
	} catch {
		return null;
	}
}

/** A link with its real destination beside it, whatever its text claims. */
export function ExternalLink({
	href,
	children,
}: {
	href: string;
	children: React.ReactNode;
}) {
	const where = destination(href);
	if (where === null) return <span>{children}</span>;
	return (
		<>
			<a
				href={href}
				title={href}
				target="_blank"
				rel="noreferrer"
				className="text-accent underline"
			>
				{children}
			</a>
			<span className="text-tertiary"> ({where})</span>
		</>
	);
}

const components: Components = {
	a: ({ href, children }) => (
		<ExternalLink href={href ?? ""}>{children}</ExternalLink>
	),
	// Loading an image would tell its host that this was read.
	img: ({ alt }) => <span className="text-tertiary">[image: {alt}]</span>,
};

const plain = (text: string) => <p className="whitespace-pre-wrap">{text}</p>;

/** Markdown from anywhere. Raw HTML is shown as text, never parsed. */
export function SafeMarkdown({ text }: { text: string }) {
	let body = plain(text);
	if (text.length <= MAX_FORMATTED) {
		try {
			// Called directly (it uses no hooks) so that a parser failure is caught here.
			body = Markdown({ children: text, components });
		} catch {
			// Pathological nesting overflows the parser. `body` stays plain.
		}
	}
	return <div className="markdown selectable break-words">{body}</div>;
}
