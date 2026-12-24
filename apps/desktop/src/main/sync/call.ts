/** What sync asks of the database, and the two answers it acts on. */

export type Call = (
	name: "import_records" | "import_state",
	args: Record<string, unknown>,
) => Promise<unknown>;

/**
 * The database answered and refused what was sent. Any error but this and
 * `TooSlow` says nothing about the data.
 */
export class Rejected extends Error {}

/** The database gave up on a statement. Less at once may get through. */
export class TooSlow extends Error {}
