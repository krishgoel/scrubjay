import { join, sep } from "node:path";

/** The only origin the window is served from. */
export const APP_ORIGIN = "app://scrubjay";

export function isAppUrl(url: string): boolean {
	return url.startsWith(`${APP_ORIGIN}/`);
}

/** The file a request for `url` may read, or null. */
export function resolveAsset(root: string, url: string): string | null {
	if (!isAppUrl(url)) return null;
	try {
		const path = join(root, decodeURIComponent(new URL(url).pathname));
		return path.startsWith(root + sep) ? path : null;
	} catch {
		return null;
	}
}

/**
 * Opening a link sends its address out, so a script must not do it alone: each
 * real click or Enter, seen by main, is good for one link within a second. A
 * click counts when released, so a slow one works; a held key counts once.
 */
export function inputGate(now = Date.now) {
	let at = Number.NEGATIVE_INFINITY;
	return {
		saw(input: { type: string; key?: string; modifiers?: string[] }) {
			const key = input.type === "keyDown" || input.type === "rawKeyDown";
			const repeat = input.modifiers?.some(
				(modifier) => modifier.toLowerCase() === "isautorepeat",
			);
			if (input.type === "mouseUp" || (key && input.key === "Enter" && !repeat))
				at = now();
		},
		spend() {
			const fresh = now() - at <= 1000;
			at = Number.NEGATIVE_INFINITY;
			return fresh;
		},
	};
}

/** A link the system browser may open, or null. */
export function externalUrl(url: string): string | null {
	try {
		const { protocol, username, password, href } = new URL(url);
		const web = protocol === "https:" || protocol === "http:";
		return web && !username && !password && href.length <= 2048 ? href : null;
	} catch {
		return null;
	}
}
