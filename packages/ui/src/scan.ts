/**
 * Passes over tags, their values and code between them. Nothing is evaluated,
 * and every look ahead is paid for, so no input takes more than a few passes.
 */
/** Attributes whose value is something to read. */
export const READABLE = [
	...["title", "label", "value", "caption", "alt", "placeholder"],
	...["query", "data", "options"],
];
/** The most one attribute value or expression may hold. */
const MAX_VALUE = 20_000;

const OPEN = /<(\/?)([A-Za-z][A-Za-z0-9-]*)/y;
const SPACE = /\s*/y;
const NAME = /[A-Za-z][\w-]*/y;
const UNQUOTED = /[^\s"'{}<>/=]+/y;
/** A string, ending on its own line. */
const STRING = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/y;
/** What only code has, as against braces in prose. */
export const SURELY_CODE = /\.map\(|=>\s*[<([{]/;
/** An operator, a call, a dot or a quote. */
const LIKE_CODE = /&&|\|\||==|!=|[+*/%<>=?!&|^."'`]|\s-\s|[\w$\]]\s*\(/;
const HOLDS = /\s*[<{]/y;
const STRING_ALONE = /\{\s*(["'])((?:(?!\1)[^\\\n{}<])*)\1\s*\}/y;
export const at = (pattern: RegExp, text: string, index: number) => {
	pattern.lastIndex = index;
	return pattern.exec(text);
};

/** How much looking ahead is left, shared so that the whole stays linear. */
export interface Budget {
	left: number;
}

/**
 * Where the `{` at `from` closes, and the words written in strings on the way.
 * Null if it never does.
 */
export function expression(text: string, from: number, budget: Budget) {
	const limit = Math.min(text.length, from + MAX_VALUE, from + budget.left);
	const open: string[] = [];
	const said: string[] = [];
	/** Each open string: where it began, and what it said before its last `${}`. */
	const strings: { from: number; text: string }[] = [];
	/** Where the words not yet taken from the innermost string begin. */
	let start = 0;
	let i = from;
	let end = -1;
	/** A quote that ran off its line: these braces are not code. */
	let broken = false;
	for (; i < limit && end < 0; i++) {
		const c = text[i] as string;
		const inside = open.at(-1);
		if (inside === '"' || inside === "'" || inside === "`") {
			if (c === "\\") i++;
			else if (c === inside) {
				open.pop();
				const string = strings.pop();
				const first = string?.from ?? start;
				const word = (string?.text ?? "") + text.slice(start, i);
				// A key, or the value behind a label, is not something to read.
				const before = text.slice(Math.max(0, first - 12), first - 1);
				const key =
					/[{,]\s*$/.test(before) && /^\s*:/.test(text.slice(i + 1, i + 8));
				if (/\p{L}|\p{N}/u.test(word) && !key)
					if (
						!/\p{L}/u.test(word) ||
						!/\b(?:value|key|id)["']?\s*:\s*$/.test(before)
					)
						said.push(word);
			} else if (inside === "`" && c === "$" && text[i + 1] === "{") {
				const string = strings.at(-1);
				if (string) string.text += `${text.slice(start, i)} `;
				open.push("{");
				i++;
			} else if (c === "\n" && inside !== "`") {
				open.pop();
				strings.pop();
				broken = true;
			}
		} else if (c === "{") open.push(c);
		else if (c === "}") {
			open.pop();
			if (!open.length) end = i;
			else if (open.at(-1) === "`") start = i + 1;
		} else if (
			(c === '"' || c === "'" || c === "`") &&
			// After a letter, or what stands for a word, it is an apostrophe.
			!/[\p{L}\p{N}}]/u.test(text[i - 1] as string)
		) {
			open.push(c);
			start = i + 1;
			strings.push({ from: start, text: "" });
		}
	}
	budget.left -= i - from;
	return end < 0 ? null : { end, said, broken };
}

/** The tag that starts at `from`, if one does. */
export function readTag(text: string, from: number, budget: Budget) {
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
	const frames: ("words" | "code" | "fragment")[] = [isCode ? "code" : "words"];
	let from = 0;
	const keep = (to: number) => {
		const word = source.slice(from, to).trim();
		if (frames.at(-1) !== "code" && word) found.push(word);
	};
	const mark = /<\/?>|<(?=\/?[A-Za-z])|[{}"'`]/g;
	for (let next = mark.exec(source); next; next = mark.exec(source)) {
		const [c] = next;
		const i = next.index;
		const code = frames.at(-1) === "code";
		if (c === "<>" || c === "</>") {
			// A fragment, in code or around tags, holds words as a tag does.
			// Elsewhere these are signs in a label.
			const opens = c === "<>" && (code || at(HOLDS, source, mark.lastIndex));
			if (!opens && !(c === "</>" && frames.at(-1) === "fragment")) continue;
			keep(i);
			if (opens) frames.push("fragment");
			else frames.pop();
			from = mark.lastIndex;
		} else if (c === "<") {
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
			// A string alone in braces is just words.
			const alone = !code && at(STRING_ALONE, source, i);
			if (!code && !alone) {
				const read = expression(source, i, budget);
				if (!read || read.broken) continue;
				// Braces in a label are words unless something in them says code.
				const inside = source.slice(i + 1, read.end);
				if (!SURELY_CODE.test(inside) && !LIKE_CODE.test(inside)) continue;
			}
			keep(i);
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
				/[\p{L}\p{N}]/u.test(word) &&
				!/^\s*:/.test(source.slice(STRING.lastIndex, STRING.lastIndex + 8))
			)
				found.push(word);
			mark.lastIndex = STRING.lastIndex;
		}
	}
	keep(source.length);
	return found;
}
