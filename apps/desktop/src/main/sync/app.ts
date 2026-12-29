/** Sync inside the app: the calls the Sources page makes, and when a pass runs. */
import { join } from "node:path";
import {
	type DesktopOutput,
	SOURCE_NAMES,
	type SourceKind,
} from "@scrubjay/core";
import { SignedOut } from "../auth/signed-out.ts";
import { type Handlers, UserError } from "../bridge.ts";
import type { Library } from "../library/database.ts";
import type { Work } from "../quit.ts";
import type { createWindows } from "../windows.ts";
import { createEngine } from "./engine.ts";
import { list, roots, WATCHED, type Watched } from "./files.ts";
import type { createReader } from "./reader.ts";
import { accountKey, openState } from "./state.ts";

/** How often the sources that are on are looked at again. */
const EVERY = 300_000;

const watched = (kind: SourceKind): kind is Watched =>
	(WATCHED as SourceKind[]).includes(kind);

export function createSync({
	home,
	data,
	email,
	project,
	built,
	call,
	emit,
	reader,
}: {
	home: string;
	/** Where the app keeps its own files. */
	data: string;
	/** Who is signed in, or null. */
	email: () => string | null;
	/** The project in use, and the one the build came with. */
	project: () => string | null;
	built: string | null;
	call: Library["call"];
	emit: ReturnType<typeof createWindows>["emit"];
	reader: Pick<ReturnType<typeof createReader>, "read" | "close">;
}) {
	const changed = () => emit("data.changed", {});
	const account = () => {
		const [who, url] = [email(), project()];
		return who && url ? accountKey(url, who) : undefined;
	};
	const engine = createEngine({
		state: openState(join(data, "sync.json"), built),
		roots: roots(home),
		list,
		read: reader.read,
		call,
		account,
		progress: (event) => emit("sync.progress", event),
		changed,
	});
	let timer: ReturnType<typeof setInterval> | undefined;

	/** A pass, not waited for: the page follows it by its events. */
	const run = (kind: Watched, asked = false) =>
		void engine
			.sync(kind, { asked })
			// The engine puts what went wrong under the source.
			.catch(() => {})
			.then(changed);
	const all = (asked = false) => {
		for (const kind of WATCHED) run(kind, asked);
	};
	const signedIn = () => {
		if (email() === null) throw new SignedOut();
	};

	const handlers: Handlers = {
		"sources.list": async (): Promise<DesktopOutput<"sources.list">> => ({
			sources: engine.sources(),
		}),
		"sources.sync": async ({ kind }) => {
			if (!watched(kind)) return {};
			signedIn();
			run(kind, true);
			return {};
		},
		"sources.pause": async ({ kind, paused }) => {
			// A kind that isn't watched has nothing to pause.
			if (!watched(kind)) return {};
			if (!paused) signedIn();
			try {
				await engine.pause(kind, paused);
			} catch {
				throw new UserError(
					paused
						? "Couldn't save the pause, so this source may start again after a restart. Check the disk."
						: "Couldn't turn this source on. Check the disk.",
				);
			}
			// Asked for, so it waits for no earlier pass or retry.
			if (!paused) run(kind, true);
			changed();
			return {};
		},
	};

	return {
		handlers,
		/** For the question before quitting. */
		running(): Work[] {
			const names = engine.working().map((kind) => SOURCE_NAMES[kind]);
			if (!names.length) return [];
			return [
				{
					doing: `syncing ${new Intl.ListFormat("en").format(names)}`,
					ifQuit: "Sync carries on by itself the next time Scrubjay opens.",
				},
			];
		},
		/** At launch and after a sign-in; only sources already on do anything. */
		start() {
			clearInterval(timer);
			timer = setInterval(() => all(), EVERY);
			all(true);
		},
		stop() {
			clearInterval(timer);
			// First the engine, so that the stopped read is not held against a file.
			engine.stop();
			reader.close();
		},
	};
}
