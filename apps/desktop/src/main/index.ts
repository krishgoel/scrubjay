import { join } from "node:path";
import { app, ipcMain, Menu } from "electron";
import { CALL } from "../channels.ts";
import { createBridge, type Handlers, senderOf } from "./bridge.ts";
import { createConnect } from "./connect/index.ts";
import {
	createWindows,
	cutNetwork,
	lockDown,
	registerAppScheme,
} from "./windows.ts";

async function start() {
	await app.whenReady();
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
	const handlers: Handlers = { ...connect.handlers };
	const bridge = createBridge({
		handlers,
		describe: connect.describe,
		confirm: windows.confirm,
	});
	ipcMain.handle(CALL, (event, name, input) =>
		bridge(senderOf(event), name, input),
	);

	windows.open();
	app.on("second-instance", () => windows.open());
	app.on("activate", () => windows.open());
}

registerAppScheme();
cutNetwork();
// Closing the window leaves the app running, as Mac apps do.
app.on("window-all-closed", () => {});
if (app.requestSingleInstanceLock()) void start();
else app.quit();
