/**
 * Importing an export the owner picks: read it, show what it holds, and save it
 * only on their yes. The window never names a file; it gets a one-use handle to
 * what main has read.
 */
import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { dirname } from "node:path";
import type {
	DesktopEvent,
	ImportedRecord,
	ImportReport,
	SourceEvent,
} from "@scrubjay/core";
import { failures, leftOut, summarize } from "@scrubjay/sources/summary";
import { type Describers, type Handlers, UserError } from "./bridge.ts";
import type { createReader } from "./sync/reader.ts";

type Kind = "chatgpt" | "claude" | "grok";
const NAMES = { chatgpt: "ChatGPT", claude: "Claude", grok: "Grok" };
type Call = (name: string, args: object) => Promise<unknown>;
/** Lane G's `send`, as far as an import uses it. */
export type Send = (
	call: Call,
	kind: Kind,
	file: { records: ImportedRecord[]; notes: [] },
	memory: undefined,
	options: { account: () => string; partial: boolean },
) => Promise<{ refused: number; later: number; saved: boolean }>;

const LIFE = 30 * 60_000;
const ENDED = "That preview has ended. Choose the file again.";
const CHANGED = "The file changed since the preview. Choose it again.";
const BUSY = "An import is already running.";
const STOPPED =
	"Import stopped. What was saved stays; import the same file again to finish.";
const TOO_LARGE =
	"This export is too large to read. If the service offers it split into parts, ask for that. If not, report it: reading very large files in pieces is the next step.";
/** The reader's reasons that all mean the same to the owner. */
const SAID = new Map([
	["This file needs too much memory to read.", TOO_LARGE],
	["This file holds too much to import at once.", TOO_LARGE],
	["Reading this file took too long.", TOO_LARGE],
]);

class Halted extends Error {}

/** What tells a file apart from how it was when it was read. */
function stamp(path: string) {
	const { dev, ino, size, mtimeMs } = statSync(path);
	return { id: `${dev}:${ino}`, size, mtimeMs };
}
type File = { path: string } & ReturnType<typeof stamp>;

const unchanged = (files: File[]) =>
	files.every(({ path, ...was }) => {
		try {
			return JSON.stringify(stamp(path)) === JSON.stringify(was);
		} catch {
			return false;
		}
	});

/**
 * The picked files, each once and oldest first: where two exports differ, the
 * last one's words are the ones kept.
 */
function picked(paths: string[]): File[] {
	const files = new Map<string, File>();
	for (const chosen of paths) {
		if (/\.json$/i.test(chosen))
			throw new UserError("That export is already unzipped. Choose the ZIP.");
		try {
			const path = realpathSync(chosen);
			const file = { path, ...stamp(path) };
			files.set(file.id, file);
		} catch {
			// Node's own error names the path.
			throw new UserError("That file could not be opened.");
		}
	}
	const all = [...files.values()].sort((a, b) => a.mtimeMs - b.mtimeMs);
	if (new Set(all.map(({ path }) => dirname(path))).size > 1)
		throw new UserError("Choose files from one folder.");
	return all;
}

export function createImports({
	pick,
	reader,
	send,
	call,
	account,
	emit,
	changed,
	now = Date.now,
}: {
	/** The native file picker; empty if closed. */
	pick: () => Promise<string[]>;
	/** A reader of its own, since cancel closes it. */
	reader: Pick<ReturnType<typeof createReader>, "read" | "close">;
	send: Send;
	call: Call;
	/** Who `call` is signed in as, if anyone. */
	account: () => string | undefined;
	emit: (progress: DesktopEvent<"sync.progress">) => void;
	changed: () => void;
	now?: () => number;
}) {
	let held:
		| {
				id: string;
				who: string;
				until: number;
				kind: Kind;
				chats: number;
				events: SourceEvent[];
				files: File[];
		  }
		| undefined;
	let expiry: ReturnType<typeof setTimeout> | undefined;
	let busy: "reading" | "importing" | undefined;
	/** Raised by cancel: whatever began before it must stop. */
	let turn = 0;

	function drop() {
		clearTimeout(expiry);
		held = undefined;
	}

	/** The preview behind a handle, if it may still be imported. */
	function preview(id: string | undefined) {
		if (held && (now() >= held.until || account() !== held.who)) drop();
		if (!held || held.id !== id) throw new UserError(ENDED);
		if (!unchanged(held.files)) {
			drop();
			throw new UserError(CHANGED);
		}
		if (!held.chats)
			throw new UserError("There is nothing to import in that file.");
		return held;
	}

	async function choose() {
		const who = account();
		if (!who) throw new UserError("Sign in to import.");
		if (busy) throw new UserError(BUSY);
		drop();
		busy = "reading";
		const mine = turn;
		try {
			const files = picked(await pick());
			const [first, ...more] = files.map((file) => file.path);
			if (!first || mine !== turn) return { preview: null };
			const result = await reader.read({
				source: "export",
				root: dirname(first),
				path: first,
				more,
			});
			if (mine !== turn) return { preview: null };
			if ("error" in result)
				throw new UserError(
					result.error.startsWith("ZIP ")
						? "That file is not a ZIP, or it is damaged."
						: (SAID.get(result.error) ?? result.error),
				);
			if (!unchanged(files))
				throw new UserError(
					"The file changed while it was read. Choose it again.",
				);
			if (account() !== who) throw new UserError(ENDED);
			const { counts, chats, from, to } = summarize(result.events);
			const kind = result.kind as Kind;
			held = {
				id: randomUUID(),
				who,
				until: now() + LIFE,
				kind,
				chats: chats.size,
				events: result.events,
				files,
			};
			// What was read is let go even if nothing asks for it again.
			expiry = setTimeout(drop, LIFE);
			expiry.unref?.();
			return {
				preview: {
					id: held.id,
					kind,
					zips: files.length,
					chats: chats.size,
					from: from ?? null,
					to: to ?? null,
					leftOut: leftOut(counts),
					failed: failures(counts),
				},
			};
		} finally {
			busy = undefined;
		}
	}

	async function bring(id: string | undefined): Promise<ImportReport> {
		if (busy) throw new UserError(BUSY);
		const { who, kind, events, chats } = preview(id);
		drop();
		busy = "importing";
		const mine = turn;
		const results = new Map<string, string>();
		const goOn = () => {
			if (mine !== turn || account() !== who) throw new Halted();
		};
		const counting: Call = async (name, args) => {
			goOn();
			const out = await call(name, args);
			if (name === "import_records") {
				const { records = [] } = out as {
					records?: { externalId: string; result: string }[];
				};
				// A long chat comes in pieces: it is new if any piece says so, and
				// unchanged only if all do.
				for (const { externalId: id, result } of records)
					if (
						!results.has(id) ||
						(result !== "unchanged" && results.get(id) !== "added")
					)
						results.set(id, result);
				emit({ kind, read: results.size, done: false });
			}
			return out;
		};
		try {
			const records = events.flatMap((e) =>
				e.type === "record" ? [e.record] : [],
			);
			const unread = events.filter((e) => e.type === "failed").length;
			const sent = await send(
				counting,
				kind,
				{ records, notes: [] },
				undefined,
				{ account: () => account() ?? "", partial: unread > 0 },
			);
			if (sent.later)
				throw new UserError(
					`${results.size} saved, ${sent.later} not saved yet. Import the same file again to finish.`,
				);
			const of = (result: string) =>
				[...results.values()].filter((r) => r === result).length;
			const unknown = events.filter(
				(e) => e.type === "unknown" && !e.what.startsWith("skipped:"),
			).length;
			return {
				read: chats,
				added: of("added"),
				updated: of("updated"),
				unchanged: of("unchanged"),
				failed: sent.refused + unread,
				notes: 0,
				unknown: unknown ? { "unrecognised types": unknown } : {},
			};
		} catch (error) {
			// `send` may see the account change before this does.
			if (mine !== turn || account() !== who) throw new UserError(STOPPED);
			throw error;
		} finally {
			busy = undefined;
			emit({ kind, read: results.size, done: true });
			if (results.size) changed();
		}
	}

	/** Ends the preview, a read and an import: cancel, sign-out and quit. */
	function cancel() {
		turn++;
		drop();
		if (busy === "reading") reader.close();
	}

	const handlers: Handlers = {
		"sources.chooseImport": choose,
		"sources.importFile": async ({ id }) => ({ report: await bring(id) }),
		"sources.cancelImport": async () => {
			cancel();
			return {};
		},
	};
	const describe: Describers = {
		"sources.importFile": async ({ id }) => {
			const { chats, kind } = preview(id);
			const count = `${chats.toLocaleString("en-US")} chat${chats === 1 ? "" : "s"}`;
			return {
				message: `Import ${count} from ${NAMES[kind]}?`,
				detail: "They are added to your library.",
				action: "Import",
			};
		},
	};

	return { handlers, describe, cancel };
}
