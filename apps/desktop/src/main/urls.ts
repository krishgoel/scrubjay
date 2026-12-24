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

/** A link the system browser may open, or null. */
export function externalUrl(url: string): string | null {
	try {
		const { protocol, username, password, href } = new URL(url);
		const web = protocol === "https:" || protocol === "http:";
		return web && !username && !password ? href : null;
	} catch {
		return null;
	}
}
