import { join } from "node:path";
import { app, ipcMain, Menu } from "electron";
import { CALL } from "../channels.ts";
import { createBridge, type Handlers } from "./bridge.ts";
import { createWindows, lockDown, registerAppScheme } from "./windows.ts";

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
	const handlers: Handlers = {
		"app.openWindow": async () => {
			windows.open();
			return {};
		},
	};
	const bridge = createBridge({
		handlers,
		describe: {},
		confirm: windows.confirm,
	});
	ipcMain.handle(CALL, (event, name, input) =>
		bridge(
			{
				url: event.senderFrame?.url ?? "",
				isMainFrame: event.senderFrame === event.sender.mainFrame,
			},
			name,
			input,
		),
	);

	windows.open();
	app.on("second-instance", () => windows.open());
	app.on("activate", () => windows.open());
}

registerAppScheme();
// Closing the window leaves the app running, as Mac apps do.
app.on("window-all-closed", () => {});
if (app.requestSingleInstanceLock()) void start();
else app.quit();
