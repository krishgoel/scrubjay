/** Asks before a quit that would cut work off, and never at a Mac shutdown. */
import type { Handlers } from "./bridge.ts";

/** Something under way: what Scrubjay is "still" doing, and what quitting does. */
export type Work = { doing: string; ifQuit: string };

export function guardQuit({
	app,
	power,
	running,
	ask,
}: {
	app: {
		on: (
			event: "before-quit",
			listener: (event: { preventDefault: () => void }) => void,
		) => unknown;
		focus: (options: { steal: boolean }) => void;
		quit: () => void;
	};
	power: { on: (event: "shutdown", listener: () => void) => unknown };
	running: () => Work[];
	ask: (options: {
		type: "warning";
		message: string;
		detail: string;
		buttons: string[];
		defaultId: number;
		cancelId: number;
	}) => Promise<{ response: number }>;
}) {
	let asking = false;
	let allow = false;
	function quitWithoutWarning() {
		allow = true;
		try {
			// Electron emits before-quit synchronously from app.quit().
			app.quit();
		} finally {
			allow = false;
		}
	}
	// Start this quit when macOS asks. Another app may cancel the logout, so
	// the notice must not grant a later, unrelated quit permission to interrupt work.
	power.on("shutdown", quitWithoutWarning);
	app.on("before-quit", (event) => {
		if (allow) return;
		const work = running();
		if (!work.length) return;
		event.preventDefault();
		if (asking) return;
		asking = true;
		app.focus({ steal: true });
		void ask({
			type: "warning",
			message: `Scrubjay is still ${new Intl.ListFormat("en").format(work.map((w) => w.doing))}.`,
			detail: work.map((w) => w.ifQuit).join(" "),
			// The first is Return's and Escape's.
			buttons: ["Keep Running", "Quit Anyway"],
			defaultId: 0,
			cancelId: 0,
		}).then(({ response }) => {
			asking = false;
			if (response === 1) quitWithoutWarning();
		});
	});
}

/** The handlers that save to the library, counted while they run. */
export function counted(handlers: Handlers) {
	let under = 0;
	const wrapped = Object.fromEntries(
		Object.entries(handlers).map(([name, handler]) => [
			name,
			async (input: never) => {
				under++;
				try {
					return await (handler as (input: never) => Promise<unknown>)(input);
				} finally {
					under--;
				}
			},
		]),
	) as Handlers;
	const running = (): Work[] =>
		under
			? [
					{
						doing: "saving to your library",
						// The answer is lost with the app, so it may or may not have landed.
						ifQuit:
							"A change being saved may not be kept: check it next time before making it again.",
					},
				]
			: [];
	return { handlers: wrapped, running };
}
