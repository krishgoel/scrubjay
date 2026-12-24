import { join } from "node:path";
import { type DesktopCall, sourceKind } from "@scrubjay/core";
import { dialog, Menu, nativeImage, Tray } from "electron";
import type { Reply } from "./bridge.ts";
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

	/** Runs a call once per source; shows the first refusal. */
	async function everySource(
		name: DesktopCall,
		input: (kind: string) => object,
	) {
		for (const kind of sourceKind.options) {
			const reply = await call(name, input(kind));
			if (reply.ok) continue;
			dialog.showErrorBox("Scrubjay", reply.error);
			return false;
		}
		return true;
	}

	const menu = Menu.buildFromTemplate([
		{
			label: "Sync now",
			click: () => void everySource("sources.sync", (kind) => ({ kind })),
		},
		{
			label: "Pause",
			type: "checkbox",
			click: async (item) => {
				const paused = item.checked;
				if (!(await everySource("sources.pause", (kind) => ({ kind, paused }))))
					item.checked = !paused;
			},
		},
		{ label: "Settings", click: () => windows.open("settings") },
		{ type: "separator" },
		{ role: "quit", label: "Quit" },
	]);

	// macOS may report a double-click as two clicks, so both are handled.
	let clicked = 0;
	tray.on("click", () => {
		if (Date.now() - clicked < 400) return windows.open();
		clicked = Date.now();
		windows.toggleDropdown(tray.getBounds());
	});
	tray.on("double-click", () => windows.open());
	tray.on("right-click", () => tray.popUpContextMenu(menu));
	return tray;
}
