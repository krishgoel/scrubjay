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

/** True when a node names a parent that is not there to follow. */
const dangles = (tree: Map<string, Node>, node: Node) =>
	node.parent != null && !tree.has(parentOf(node) ?? "");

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

/** The spoken messages that no other follows, and whether a link is broken. */
function leaves(tree: Map<string, Node>, spoken: (id: string) => boolean) {
	const followed = new Set<string>();
	let broken = false;
	for (const [start, node] of tree) {
		if (!spoken(start)) continue;
		broken ||= dangles(tree, node);
		let id = parentOf(node);
		while (id && !followed.has(id)) {
			followed.add(id);
			const above = tree.get(id);
			if (above) broken ||= dangles(tree, above);
			id = parentOf(above);
		}
	}
	const ids = [...tree.keys()].filter((id) => spoken(id) && !followed.has(id));
	return { ids, broken };
}

/** The newest; the last listed when any of them has no time. */
function newest(ids: string[], time: (id: string) => number) {
	if (ids.some((id) => !time(id))) return ids.at(-1);
	let best = ids[0];
	for (const id of ids) if (time(id) >= time(best ?? "")) best = id;
	return best;
}

/** Every message by time; one without stays after the one listed before it. */
function everything(tree: Map<string, Node>, time: (id: string) => number) {
	let last = 0;
	return [...tree]
		.filter(([, node]) => node.message)
		.map(([id]) => {
			last = time(id) || last;
			return { id, at: last };
		})
		.sort((a, b) => a.at - b.at)
		.map(({ id }) => id);
}

/**
 * The branch the user last saw. Without a usable `current_node`, the one ending
 * in the newest message. Where a link is broken the branch cannot be told, so
 * every message is taken and `broken` is set. null when a chain is too long.
 */
export function branch(
	tree: Map<string, Node>,
	current: string | null | undefined,
	time: (id: string) => number,
	spoken: (id: string) => boolean,
): { path: string[]; broken: boolean } | null {
	let path = current && tree.has(current) ? chain(tree, current) : [];
	let broken = false;
	if (path && !path.some(spoken)) {
		const found = leaves(tree, spoken);
		const leaf = newest(found.ids, time);
		if (leaf) {
			path = chain(tree, leaf);
			broken = found.broken;
		}
	}
	if (!path) return null;
	// With nothing said by either side, take each message so it is accounted for.
	if (!path.length && ![...tree.keys()].some(spoken))
		return { path: everything(tree, time), broken: false };
	const [first] = path;
	broken ||= !!first && tree.get(first)?.parent != null;
	return { path: broken ? everything(tree, time) : path, broken };
}
