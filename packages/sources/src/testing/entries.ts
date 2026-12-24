import type { ZipEntry } from "../zip.ts";

/** A ZIP entry without the ZIP, for tests about what is inside. */
export const entry = (name: string, value: unknown): ZipEntry => ({
	name: name.split("/").at(-1) ?? name,
	path: name,
	read: () =>
		Buffer.from(typeof value === "string" ? value : JSON.stringify(value)),
});
