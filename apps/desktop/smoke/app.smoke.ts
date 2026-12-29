// Runs the built app, so it needs a Mac: `bun run --filter @scrubjay/desktop smoke`.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MENU = [
	"Open Scrubjay",
	"Search…",
	"New Note",
	"separator",
	"Settings…",
	"separator",
	"Quit Scrubjay",
];

test("the built app keeps its page boxed in", async () => {
	const profile = await mkdtemp(join(tmpdir(), "scrubjay-smoke-"));
	const run = Bun.spawn(
		[
			join(import.meta.dirname, "../node_modules/.bin/electron"),
			join(import.meta.dirname, "harness.cjs"),
			`--user-data-dir=${profile}`,
		],
		{ stdout: "pipe", stderr: "pipe", timeout: 60_000 },
	);
	const [output, errors] = await Promise.all([
		new Response(run.stdout).text(),
		new Response(run.stderr).text(),
	]);
	await run.exited;
	await rm(profile, { recursive: true, force: true });
	const line = output.split("\n").find((l) => l.startsWith("SMOKE "));
	if (!line) throw new Error(`No result (exit ${run.exitCode}): ${errors}`);

	expect(JSON.parse(line.slice("SMOKE ".length))).toEqual({
		menu: MENU,
		rightMenu: MENU,
		boundsKept: true,
		scriptedSave: "Not allowed.",
		space: { saved: ["ran"], opened: [] },
		loginItems: 0,
		spaceElsewhere: ["Not allowed.", "Not allowed."],
		question: ["Look at the change first."],
		"body reduce light": "rgb(255, 255, 255)",
		"body reduce dark": "rgb(30, 30, 30)",
		"body no-preference dark": "rgba(0, 0, 0, 0)",
		screens: {
			sections: true,
			unavailable: true,
			menu: "Settings",
			menuAgain: "Settings",
			search: "Search",
			note: "Title",
			noteOn: "Memory",
			noteFromPage: "Title",
			signedOut: true,
			signedIn: false,
			unapproved: true,
			unlinked: { why: true, editable: false },
			blocked: [],
		},
		composing: { open: true, query: "hi" },
		escape: { closed: true, reopenedQuery: "" },
		activated: 0,
		secondLaunch: { code: 0, broughtForward: 1 },
		process: {
			sandboxed: true,
			contextIsolation: true,
			nodeIntegration: false,
			disableDialogs: true,
		},
		page: {
			require: "undefined",
			process: "undefined",
			bridge: ["call", "on"],
			inline: "blocked",
			fetchSelf: "blocked",
			refused: "connect-src",
			notify: "denied",
			permissions: ["denied", "denied"],
			removed: "Not allowed.",
		},
		focusTaken: 0,
		scripted: {
			opened: [],
			newWindows: 0,
			url: "app://scrubjay/index.html#window",
		},
		click: ["https://example.invalid/0"],
		unseen: [],
		unfocused: [],
		enter: ["https://example.invalid/0"],
		openClick: ["Not allowed.", "Not allowed.", "ran"],
		foreign: "Not allowed.",
		webrtc: { udp: 0, tcp: 0 },
		network: { main: 200, chromium: "no name lookup" },
		webviewPrevented: true,
		downloadPrevented: true,
		closedDespitePage: true,
	});
}, 90_000);
