import { join } from "node:path";
import { type DesktopCall, sourceKind } from "@scrubjay/core";
import { dialog, Menu, nativeImage, Tray } from "electron";
import type { Reply } from "./bridge.ts";
import { allPaused, setPaused } from "./pause.ts";
import type { createWindows } from "./windows.ts";

export function createTray(
	windows: ReturnType<typeof createWindows>,
	call: (name: DesktopCall, input: unknown) => Promise<Reply>,
) {
	const icon = nativeImage.createFromPath(
		join(import.meta.dirname, "../../resources/trayTemplate.png"),
	);
	const tray = new Tray(icon);
	tray.setToolTip("Scrubjay");

	const show = (error: string) => dialog.showErrorBox("Scrubjay", error);

	async function syncNow() {
		for (const kind of sourceKind.options) {
			const reply = await call("sources.sync", { kind });
			if (!reply.ok) return show(reply.error);
		}
	}

	const menu = Menu.buildFromTemplate([
		{ label: "Sync now", click: () => void syncNow() },
		{
			id: "pause",
			label: "Pause",
			type: "checkbox",
			click: async (item) => {
				const { checked, error } = await setPaused(call, item.checked);
				item.checked = checked;
				if (error) show(error);
			},
		},
		{ label: "Settings", click: () => windows.open("settings") },
		{ type: "separator" },
		{ role: "quit", label: "Quit" },
	]);

	// macOS may report a double-click as two clicks, so both are handled.
	let clicked = 0;
	tray.on("click", () => {
		if (Date.now() - clicked < 400) return void windows.open();
		clicked = Date.now();
		windows.toggleDropdown(tray.getBounds());
	});
	tray.on("double-click", () => windows.open());
	tray.on("right-click", async () => {
		const pause = menu.getMenuItemById("pause");
		// The menu holds Quit, so it can't wait long on whoever answers.
		const late = new Promise<null>((done) => setTimeout(done, 200, null));
		if (pause)
			pause.checked =
				(await Promise.race([allPaused(call), late])) ?? pause.checked;
		tray.popUpContextMenu(menu);
	});
	return tray;
}
