import { join } from "node:path";
import { app, globalShortcut, ipcMain, Menu } from "electron";
import { CALL } from "../channels.ts";
import { SignedOut } from "./auth/signed-out.ts";
import { createBridge, type Handlers, senderOf } from "./bridge.ts";
import { createConnect } from "./connect/index.ts";
import { confirmed } from "./library/confirmed.ts";
import { database } from "./library/database.ts";
import { reads } from "./library/reads.ts";
import { writes } from "./library/writes.ts";
import { createSettings } from "./settings.ts";
import { createTray } from "./tray.ts";
import { APP_ORIGIN } from "./urls.ts";
import {
	createWindows,
	cutNetwork,
	lockDown,
	registerAppScheme,
	spendInput,
} from "./windows.ts";

async function start() {
	await app.whenReady();
	app.dock?.hide();
	// No reload or developer tools in the menu.
	Menu.setApplicationMenu(
		Menu.buildFromTemplate([
			{ role: "appMenu" },
			{ role: "editMenu" },
			{ role: "windowMenu" },
		]),
	);
	lockDown(join(import.meta.dirname, "../renderer"));

	const windows = createWindows();
	const connect = createConnect(app.getPath("home"));
	const openSearch = () => windows.showDropdown(tray.getBounds(), "search");
	const settings = createSettings(
		join(app.getPath("userData"), "settings.json"),
		{
			register: (shortcut) => globalShortcut.register(shortcut, openSearch),
			unregister: (shortcut) => globalShortcut.unregister(shortcut),
			// An unpackaged app would register Electron itself as the login item.
			openAtLogin: (openAtLogin) => {
				if (app.isPackaged) app.setLoginItemSettings({ openAtLogin });
			},
		},
	);
	// Sign-in hands over the real `send`. Until then nobody is signed in.
	const library = database(async () => {
		throw new SignedOut();
	});
	const changed = () => windows.emit("data.changed", {});
	const asked = confirmed(library, changed);
	const handlers: Handlers = {
		...connect.handlers,
		...reads(library),
		...writes(library, changed),
		...asked.handlers,
		"settings.get": async () => settings.get(),
		"settings.save": (next) => settings.save(next),
		"app.openWindow": async () => {
			windows.open();
			return {};
		},
	};
	const bridge = createBridge({
		handlers,
		describe: { ...connect.describe, ...asked.describe },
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
	const tray = createTray(windows, (name, input) =>
		bridge({ url: `${APP_ORIGIN}/`, isMainFrame: true }, name, input),
	);

	app.on("second-instance", () => windows.open());
	app.on("activate", () => windows.open());
}

registerAppScheme();
cutNetwork();
// The app lives in the menu bar, with or without windows.
app.on("window-all-closed", () => {});
if (app.requestSingleInstanceLock()) void start();
else app.quit();
