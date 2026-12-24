// Citation markers are private-use characters around a kind and its payload. An
// entity or a link carries words of the sentence; the rest point at sources.
const OPEN = "\ue200";
const CLOSE = "\ue201";
const SEPARATOR = "\ue202";

function label(marker: string): string {
	const [kind, payload = ""] = marker.split(SEPARATOR);
	if (kind === "url") return payload;
	if (kind !== "entity") return "";
	try {
		const name = JSON.parse(payload)?.[1];
		return typeof name === "string" ? name : "";
	} catch {
		return "";
	}
}

/**
 * One pass, so markers that never close cost nothing. A closer pairs with the
 * nearest opener, so prose after an unfinished one is kept.
 */
export function cleanMarkers(text: string): string {
	const pieces = text.split(CLOSE);
	const tail = pieces.pop() ?? "";
	const kept = pieces.map((piece) => {
		const at = piece.lastIndexOf(OPEN);
		return at < 0 ? piece : piece.slice(0, at) + label(piece.slice(at + 1));
	});
	// The first line keeps its indent.
	return [...kept, tail]
		.join("")
		.replace(/[\ue200-\ue204]/g, "")
		.replace(/^\s*\n/, "")
		.trimEnd();
}
