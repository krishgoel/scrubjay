import { join } from "node:path";
import { app, ipcMain, Menu } from "electron";
import { CALL } from "../channels.ts";
import { createBridge, type Handlers } from "./bridge.ts";
import { createSettings } from "./settings.ts";
import { createTray } from "./tray.ts";
import { APP_ORIGIN } from "./urls.ts";
import { createWindows, lockDown, registerAppScheme } from "./windows.ts";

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
	const settings = createSettings(
		join(app.getPath("userData"), "settings.json"),
		() => windows.showDropdown(tray.getBounds(), "search"),
	);
	const handlers: Handlers = {
		"settings.get": async () => settings.get(),
		"settings.save": (next) => settings.save(next),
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
	const tray = createTray(windows, (name, input) =>
		bridge({ url: `${APP_ORIGIN}/`, isMainFrame: true }, name, input),
	);

	app.on("second-instance", () => windows.open());
	app.on("activate", () => windows.open());
}

registerAppScheme();
// The app lives in the menu bar, with or without windows.
app.on("window-all-closed", () => {});
if (app.requestSingleInstanceLock()) void start();
else app.quit();
