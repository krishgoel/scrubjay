// `bun run demo`: the real windows over invented data, held in memory. Its own
// entry and build, so none of this is in the app. It reads nothing of yours,
// registers no login item or shortcut, and signs in to nothing.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type DesktopCall,
	desktopContract,
	desktopEvents,
} from "@scrubjay/core";
import { app, ipcMain, Menu } from "electron";
import { sampleClient } from "../../../packages/ui/dev/sample-client.ts";
import { CALL } from "../src/channels.ts";
import { createBridge, type Handlers, senderOf } from "../src/main/bridge.ts";
import { createTray } from "../src/main/tray.ts";
import { APP_ORIGIN } from "../src/main/urls.ts";
import {
	createWindows,
	cutNetwork,
	lockDown,
	registerAppScheme,
	spendInput,
} from "../src/main/windows.ts";

// Its own folder, so a real Scrubjay can be running and is never touched.
const profile = mkdtempSync(join(tmpdir(), "scrubjay-demo-"));
app.setPath("userData", profile);
app.on("quit", () => rmSync(profile, { recursive: true, force: true }));

// The sample data was written around this day; show it as around today.
const DAY = 86_400_000;
const moved =
	(Math.floor(Date.now() / DAY) - Date.parse("2026-03-06") / DAY) * DAY;
const redate = <T>(value: T): T =>
	JSON.parse(JSON.stringify(value), (_, text) => {
		// The daily note is titled with its day.
		if (text === "6 March")
			return new Date(Date.parse("2026-03-06") + moved).toLocaleDateString(
				"en-GB",
				{ day: "numeric", month: "long" },
			);
		if (!/^2026-\d\d-\d\d(T[\d:.]+Z)?$/.test(text)) return text;
		const iso = new Date(Date.parse(text) + moved).toISOString();
		return text.length === 10 ? iso.slice(0, 10) : iso;
	});

// Beside the traffic lights in the window; above the search box in the narrow panel.
const LABEL = `body::after { content: "Sample data"; position: fixed; left: 92px;
	top: 19px; font: 11px system-ui; opacity: 0.6; pointer-events: none }
	@media (max-width: 400px) { body::after { left: 50%; top: 0;
		transform: translateX(-50%); font-size: 9px } }`;
app.on("web-contents-created", (_, contents) => {
	contents.on("did-finish-load", () => void contents.insertCSS(LABEL));
});

/** What the app would ask natively before a call that needs it. */
const asks = (message: string, action: string) => async () => ({
	message,
	detail: "This is sample data. Nothing real is changed.",
	action,
});

async function start() {
	await app.whenReady();
	app.dock?.hide();
	Menu.setApplicationMenu(
		Menu.buildFromTemplate([
			{ role: "appMenu" },
			{ role: "editMenu" },
			{ role: "windowMenu" },
		]),
	);
	lockDown(join(import.meta.dirname, "../renderer"));

	const windows = createWindows();
	const sample = sampleClient("ready");
	for (const name of Object.keys(
		desktopEvents,
	) as (keyof typeof desktopEvents)[])
		sample.on(name, (event) => windows.emit(name, redate(event)));
	const handlers: Handlers = Object.fromEntries(
		(Object.keys(desktopContract) as DesktopCall[]).map((name) => [
			name,
			async (input: never) => redate(await sample.call(name, input)),
		]),
	);
	handlers["app.openWindow"] = async () => {
		windows.open();
		return {};
	};
	const bridge = createBridge({
		handlers,
		describe: {
			"connect.approve": asks("Let this AI in?", "Approve"),
			"memories.forget": asks("Forget this memory?", "Forget"),
		},
		confirm: windows.confirm,
	});
	ipcMain.handle(CALL, (event, name, input) =>
		bridge(
			{
				...senderOf(event),
				spendInput: (space: boolean) => spendInput(event.sender, space),
			},
			name,
			input,
		),
	);
	createTray(windows, (name, input) =>
		bridge({ url: `${APP_ORIGIN}/`, isMainFrame: true }, name, input),
	);
	app.on("activate", () => windows.open());
	windows.open();
}

registerAppScheme();
cutNetwork();
app.on("window-all-closed", () => {});
void start();
