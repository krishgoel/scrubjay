/**
 * Where a database request goes. Only this project's /rest/v1/, judged on the
 * address after parsing, because that is what gets the person's token.
 */
export function databaseUrl(project: string, path: string) {
	const base = new URL(project);
	const url = URL.parse(path, base);
	if (
		url?.origin !== base.origin ||
		!url.pathname.startsWith("/rest/v1/") ||
		// A server may decode these into separators after we have looked.
		/%(2f|5c)/i.test(url.pathname)
	)
		throw new Error("not a database path");
	return url;
}
