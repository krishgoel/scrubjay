/**
 * Importing an export the owner picks: read it, show what it holds, and save it
 * only on their yes. The window never names a file; it gets a one-use handle to
 * what main has read.
 */
import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { dirname } from "node:path";
import type { DesktopEvent, ImportReport } from "@scrubjay/core";
import {
	failures,
	leftOut,
	summarize,
	WHOLE_FILES,
} from "@scrubjay/sources/summary";
import { type Describers, type Handlers, UserError } from "./bridge.ts";
import type { Library } from "./library/database.ts";
import type { Work } from "./quit.ts";
import type { createReader } from "./sync/reader.ts";
import type { send as sendToLibrary } from "./sync/send.ts";

type Kind = "chatgpt" | "claude" | "grok";
const NAMES = { chatgpt: "ChatGPT", claude: "Claude", grok: "Grok" };
type Call = Library["call"];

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
	const { dev, ino, size, mtimeMs, ctimeMs } = statSync(path);
	// `ctime` cannot be set back, so a rewrite that restores the rest still shows.
	return { id: `${dev}:${ino}`, size, mtimeMs, ctimeMs };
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

/** The picked files, each once, in the order given. */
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
	const all = [...files.values()];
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
	send: typeof sendToLibrary;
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
				/** Whole files that could not be read. */
				broken: number;
				files: File[];
		  }
		| undefined;
	let expiry: ReturnType<typeof setTimeout> | undefined;
	let busy: "reading" | "importing" | undefined;
	/** What the question before quitting names; choosing a file is not work. */
	let work: Work | undefined;
	/** Raised by cancel: whatever began before it must stop. */
	let turn = 0;

	function drop() {
		clearTimeout(expiry);
		held = undefined;
	}

	/** The preview behind a handle, if it may still be imported. */
	function preview(id: string) {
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

	/** Reads the files, which must be the same after as before. */
	async function read(files: File[]) {
		const [first = "", ...more] = files.map((file) => file.path);
		const result = await reader.read({
			source: "export",
			root: dirname(first),
			path: first,
			more,
		});
		if ("error" in result)
			throw new UserError(
				result.error.startsWith("ZIP ")
					? "That file is not a ZIP, or it is damaged."
					: (SAID.get(result.error) ?? result.error),
			);
		if (!unchanged(files)) throw new UserError(CHANGED);
		return result;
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
			if (!files.length || mine !== turn) return { preview: null };
			work = {
				doing: "reading your export",
				ifQuit: "Nothing from it is saved yet, so choose the file again.",
			};
			const result = await read(files).catch((error) => {
				if (mine !== turn) return undefined;
				throw error;
			});
			if (!result || mine !== turn) return { preview: null };
			if (account() !== who) throw new UserError(ENDED);
			const { counts, chats, from, to } = summarize(result.events);
			const kind = result.kind as Kind;
			const failed = failures(counts);
			// Only the counts are kept: the chats are read again on a yes.
			held = {
				id: randomUUID(),
				who,
				until: now() + LIFE,
				kind,
				chats: chats.size,
				broken: failed.find((f) => f.reason === WHOLE_FILES)?.count ?? 0,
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
					failed,
				},
			};
		} finally {
			busy = undefined;
			work = undefined;
		}
	}

	async function bring(
		id: string,
	): Promise<{ report: ImportReport; misplaced?: number }> {
		if (busy) throw new UserError(BUSY);
		const { who, kind, files, chats } = preview(id);
		drop();
		busy = "importing";
		work = {
			doing: `importing your ${NAMES[kind]} export`,
			ifQuit:
				"The import does not carry on by itself. What was saved stays; import the same file again to finish.",
		};
		const mine = turn;
		const results = new Map<string, string>();
		/** Chats saved whole, and whether anything was saved at all. */
		let saved = 0;
		let kept = false;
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
			}
			return out;
		};
		try {
			const { events } = await read(files);
			goOn();
			const records = events.flatMap((e) =>
				e.type === "record" ? [e.record] : [],
			);
			const unread = events.filter((e) => e.type === "failed").length;
			const sent = await send(
				counting,
				kind,
				{ records, notes: [] },
				undefined,
				{
					account: () => account() ?? "",
					partial: unread > 0,
					keep(memory) {
						kept = true;
						saved = Object.values(memory.records).filter(
							(record) => record.digest,
						).length;
						emit({ kind, read: saved, done: false });
					},
				},
			);
			if (sent.later)
				throw new UserError(
					`${saved} saved, ${sent.later} not saved yet. Import the same file again to finish.`,
				);
			const of = (result: string) =>
				[...results.values()].filter((r) => r === result).length;
			const unknown = summarize(events).counts.get("unrecognised types");
			const report = {
				read: chats,
				added: of("added"),
				updated: of("updated"),
				unchanged: of("unchanged"),
				failed: sent.refused + unread,
				notes: 0,
				unknown: unknown ? { "unrecognised types": unknown } : {},
			};
			return { report, ...(sent.misplaced && { misplaced: sent.misplaced }) };
		} catch (error) {
			// `send` may see the account change before this does.
			if (mine !== turn || account() !== who) throw new UserError(STOPPED);
			throw error;
		} finally {
			busy = undefined;
			work = undefined;
			emit({ kind, read: saved, done: true });
			if (kept) changed();
		}
	}

	/** Ends the preview, a read and an import: cancel, sign-out and quit. */
	function cancel() {
		turn++;
		drop();
		if (busy) reader.close();
	}

	const handlers: Handlers = {
		"sources.chooseImport": choose,
		"sources.importFile": ({ id }) => bring(id),
		"sources.cancelImport": async () => {
			cancel();
			return {};
		},
	};
	const describe: Describers = {
		"sources.importFile": async ({ id }) => {
			const { chats, kind, broken } = preview(id);
			const n = (value: number, of: string) =>
				`${value.toLocaleString("en-US")} ${of}${value === 1 ? "" : "s"}`;
			const count = n(chats, "chat");
			return {
				message: `Import ${count} from ${NAMES[kind]}?`,
				detail: broken
					? `They are added to your library. ${n(broken, "whole file")} couldn't be read, so chats may be missing.`
					: "They are added to your library.",
				action: "Import",
			};
		},
	};

	return { handlers, describe, cancel, running: () => (work ? [work] : []) };
}
