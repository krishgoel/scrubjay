import * as schema from "./schema.ts";

/** Far beyond any real chat; a longer chain is hostile. */
const MAX_DEPTH = 100_000;

export interface Node {
	parent?: unknown;
	message?: unknown;
}

export function nodes(mapping: object) {
	const tree = new Map<string, Node>();
	let unreadable = 0;
	for (const [id, value] of Object.entries(mapping)) {
		const node = schema.node.safeParse(value);
		if (node.success) tree.set(id, node.data);
		else unreadable++;
	}
	return { tree, unreadable };
}

const parentOf = (node: Node | undefined) =>
	typeof node?.parent === "string" ? node.parent : undefined;

/** The chain of parents ending at `leaf`, oldest first; null if too long. */
function chain(tree: Map<string, Node>, leaf: string): string[] | null {
	const seen = new Set<string>();
	let id: string | undefined = leaf;
	while (id && tree.has(id) && !seen.has(id)) {
		if (seen.size >= MAX_DEPTH) return null;
		seen.add(id);
		id = parentOf(tree.get(id));
	}
	return [...seen].reverse();
}

/** The spoken messages that no other follows. */
function leaves(tree: Map<string, Node>, spoken: (id: string) => boolean) {
	const followed = new Set<string>();
	for (const [start, node] of tree) {
		if (!spoken(start)) continue;
		let id = parentOf(node);
		while (id && !followed.has(id)) {
			followed.add(id);
			id = parentOf(tree.get(id));
		}
	}
	return [...tree.keys()].filter((id) => spoken(id) && !followed.has(id));
}

/**
 * Where a node's chain of parents ends: at a parent that is missing, or else at
 * a node. Messages that end at the same place hang together.
 */
function anchors(tree: Map<string, Node>) {
	const known = new Map<string, string>();
	return (start: string) => {
		const walked = new Set<string>();
		let id = start;
		let end = known.get(id);
		// Not `!end`: a key may be the empty string.
		while (end === undefined) {
			walked.add(id);
			const parent = parentOf(tree.get(id));
			// A missing parent ends the next round, under its own id.
			if (!parent || walked.has(parent)) end = id;
			else {
				id = parent;
				end = known.get(id);
			}
		}
		for (const step of walked) known.set(step, end);
		return end;
	};
}

/** The newest; the last listed when any of them has no time. */
function newest(ids: string[], time: (id: string) => number) {
	if (ids.some((id) => !time(id))) return ids.at(-1);
	let best = ids[0];
	for (const id of ids) if (time(id) >= time(best ?? "")) best = id;
	return best;
}

/**
 * Every message by time, but never before what it answers. One without a time
 * stays after the one listed before it.
 */
function everything(tree: Map<string, Node>, time: (id: string) => number) {
	let last = 0;
	const byTime = [...tree]
		.filter(([, node]) => node.message)
		.map(([id]) => {
			last = time(id) || last;
			return { id, at: last };
		})
		.sort((a, b) => a.at - b.at);
	const done = new Set<string>();
	const ordered: string[] = [];
	for (const { id: start } of byTime) {
		const above: string[] = [];
		let id: string | undefined = start;
		while (id !== undefined && tree.has(id) && !done.has(id)) {
			done.add(id);
			above.push(id);
			id = parentOf(tree.get(id));
		}
		// Not `push(...above)`: a long chain would overflow the stack.
		for (const each of above.reverse()) ordered.push(each);
	}
	return ordered;
}

/**
 * The branch the user last saw. Without a usable `current_node`, the one ending
 * in the newest message. Where some messages do not hang from the top of that
 * branch, a link is broken and the branch cannot be told, so every message is
 * taken and `broken` is set. A chat that only lost its root keeps its branch.
 * null when a chain is too long.
 */
export function branch(
	tree: Map<string, Node>,
	current: string | null | undefined,
	time: (id: string) => number,
	spoken: (id: string) => boolean,
): { path: string[]; broken: boolean } | null {
	let path = current && tree.has(current) ? chain(tree, current) : [];
	if (path && !path.some(spoken)) {
		const leaf = newest(leaves(tree, spoken), time);
		if (leaf) path = chain(tree, leaf);
	}
	if (!path) return null;
	const said = [...tree.keys()].filter(spoken);
	// With nothing said by either side, take each message so it is accounted for.
	if (!path.length && !said.length)
		return { path: everything(tree, time), broken: false };
	const [top] = path;
	const anchor = anchors(tree);
	const broken = !!top && said.some((id) => anchor(id) !== anchor(top));
	return { path: broken ? everything(tree, time) : path, broken };
}
