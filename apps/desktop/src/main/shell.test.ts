// The dropdown and tray, over a stand-in for the parts of Electron they touch.
import { expect, mock, test } from "bun:test";
import { EventEmitter } from "node:events";
import { sourceKind } from "@scrubjay/core";

const made: FakeWindow[] = [];
class FakeWindow extends EventEmitter {
	static getFocusedWindow = () => null;
	visible = false;
	webContents = new EventEmitter();
	workspaces: unknown;
	constructor() {
		super();
		made.push(this);
	}
	loadURL = async () => {};
	show = () => {
		this.visible = true;
	};
	hide = () => {
		this.visible = false;
	};
	isDestroyed = () => false;
	setVisibleOnAllWorkspaces = (_: boolean, options: unknown) => {
		this.workspaces = options;
	};
}

let answer = (_: { response: number }) => {};
const shown: boolean[] = [];
const tray = new EventEmitter();

mock.module("electron", () => ({
	app: { on: () => {} },
	BrowserWindow: FakeWindow,
	dialog: {
		showMessageBox: () =>
			new Promise((done) => {
				answer = done;
			}),
	},
	Menu: {
		buildFromTemplate: (items: { id?: string; checked?: boolean }[]) => ({
			getMenuItemById: (id: string) => items.find((item) => item.id === id),
		}),
	},
	nativeImage: { createFromPath: () => ({}) },
	Tray: class {
		setToolTip = () => {};
		on = tray.on.bind(tray);
		popUpContextMenu = (menu: {
			getMenuItemById: (id: string) => { checked?: boolean };
		}) => shown.push(menu.getMenuItemById("pause").checked === true);
	},
	protocol: {},
	screen: {},
	session: {},
	shell: {},
}));
const { createWindows } = await import("./windows.ts");
const { createTray } = await import("./tray.ts");

test("the dropdown hides when it loses focus, except during a question", async () => {
	const windows = createWindows();
	const dropdown = made.at(-1) as FakeWindow;
	const blurred = () => {
		dropdown.show();
		dropdown.emit("blur");
		return dropdown.visible;
	};
	expect(blurred()).toBe(false);
	const asked = windows.confirm({ message: "m", detail: "d", action: "Add" });
	expect(blurred()).toBe(true);
	answer({ response: 0 });
	await asked;
	expect(blurred()).toBe(false);
	// Changing the process type would take the Dock icon away with it.
	expect(dropdown.workspaces).toMatchObject({ skipTransformProcessType: true });
});

test("Escape closes the dropdown, unless it is ending a composition", () => {
	const before = made.length;
	createWindows();
	const dropdown = made[before] as FakeWindow;
	const press = (key: string, isComposing = false) => {
		dropdown.show();
		const event = { preventDefault: () => {} };
		const input = { type: "keyDown", key, isComposing };
		dropdown.webContents.emit("before-input-event", event, input);
		return dropdown.visible;
	};
	expect(press("Escape")).toBe(false);
	expect(press("Escape", true)).toBe(true);
	expect(press("Enter")).toBe(true);
});

test("the menu opens with the latest tick, even if nothing answers", async () => {
	let paused = true;
	let stuck = false;
	createTray({} as never, () =>
		stuck
			? new Promise<never>(() => {})
			: Promise.resolve({
					ok: true,
					value: {
						sources: sourceKind.options.map((kind) => ({ kind, paused })),
					},
				}),
	);
	const rightClick = async () => {
		tray.emit("right-click");
		await Bun.sleep(400);
		return shown.splice(0);
	};
	expect(await rightClick()).toEqual([true]);
	paused = false;
	expect(await rightClick()).toEqual([false]);
	paused = true;
	await rightClick();
	stuck = true;
	expect(await rightClick()).toEqual([true]);
});
