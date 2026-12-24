import * as schema from "./schema.ts";

/** Far beyond any real chat; a longer chain is hostile. */
const MAX_DEPTH = 100_000;

export interface Node {
	parent?: string | null | undefined;
	message?: unknown;
}

export function nodes(mapping: object): Map<string, Node> {
	const found = new Map<string, Node>();
	for (const [id, value] of Object.entries(mapping)) {
		const node = schema.node.safeParse(value);
		if (node.success) found.set(id, node.data);
	}
	return found;
}

/** The chain of parents ending at `leaf`, oldest first; null if too long. */
function chain(tree: Map<string, Node>, leaf: string): string[] | null {
	const seen = new Set<string>();
	let id: string | null | undefined = leaf;
	while (id && tree.has(id) && !seen.has(id)) {
		if (seen.size >= MAX_DEPTH) return null;
		seen.add(id);
		id = tree.get(id)?.parent;
	}
	return [...seen].reverse();
}

/** The latest message that no other message follows, if the tree has one. */
function newestLeaf(
	tree: Map<string, Node>,
	time: (node: Node) => number,
): string | undefined {
	const followed = new Set<string>();
	for (const node of tree.values()) {
		if (!node.message) continue;
		let id = node.parent;
		while (id && !followed.has(id)) {
			followed.add(id);
			id = tree.get(id)?.parent;
		}
	}
	let best: string | undefined;
	let latest = Number.NEGATIVE_INFINITY;
	for (const [id, node] of tree) {
		if (!node.message || followed.has(id) || time(node) < latest) continue;
		best = id;
		latest = time(node);
	}
	return best;
}

/**
 * The branch the user last saw. Without a usable `current_node`, the one ending
 * in the newest message. `[]` when there is none, null when it is too long.
 */
export function branch(
	tree: Map<string, Node>,
	current: string | null | undefined,
	time: (node: Node) => number,
): string[] | null {
	if (current && tree.has(current)) {
		const path = chain(tree, current);
		if (!path || path.some((id) => tree.get(id)?.message)) return path;
	}
	const leaf = newestLeaf(tree, time);
	return leaf ? chain(tree, leaf) : [];
}
