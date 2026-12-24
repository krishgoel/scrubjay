import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { type DesktopEvent, desktopEvents } from "@scrubjay/core";
import {
	app,
	BrowserWindow,
	dialog,
	type OpenDialogOptions,
	protocol,
	type Rectangle,
	screen,
	session,
	shell,
	type WebContents,
} from "electron";
import { eventChannel } from "../channels.ts";
import type { Question } from "./bridge.ts";
import { ask } from "./confirm.ts";
import {
	APP_ORIGIN,
	externalUrl,
	inputGate,
	isAppUrl,
	resolveAsset,
} from "./urls.ts";

const CSP =
	"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript",
	".css": "text/css",
	".svg": "image/svg+xml",
	".png": "image/png",
	".woff2": "font/woff2",
};
const DROPDOWN = { width: 360, height: 520 };
// Native blur behind a page that paints nothing opaque, so nothing flashes.
const GLASS = {
	visualEffectState: "active",
	backgroundColor: "#00000000",
} as const;

/** Must run before the app is ready. */
export function registerAppScheme() {
	protocol.registerSchemesAsPrivileged([
		{ scheme: "app", privileges: { standard: true, secure: true } },
	]);
}

/**
 * WebRTC and DNS prefetch get around the CSP, so Chromium resolves no names at
 * all. Main's own requests use Node's fetch, never Electron's net. Must run
 * before the app is ready.
 */
export function cutNetwork() {
	app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND");
}

/** The window's files, and the limits every page lives under. */
export function lockDown(rendererRoot: string) {
	protocol.handle("app", async (request) => {
		const path = resolveAsset(rendererRoot, request.url);
		const body = path && (await readFile(path).catch(() => null));
		if (!path || !body) return new Response(null, { status: 404 });
		return new Response(new Uint8Array(body), {
			headers: {
				"content-type": TYPES[extname(path)] ?? "application/octet-stream",
				"content-security-policy": CSP,
				"x-content-type-options": "nosniff",
			},
		});
	});
	session.defaultSession.setPermissionRequestHandler((_, __, done) =>
		done(false),
	);
	session.defaultSession.setPermissionCheckHandler(() => false);
	session.defaultSession.on("will-download", (event) => event.preventDefault());
}

const gates = new WeakMap<WebContents, ReturnType<typeof inputGate>>();

/** True once for each real input, and only while its window is in front. */
export function spendInput(contents: WebContents, space = false): boolean {
	const window = BrowserWindow.fromWebContents(contents);
	return !!(
		window?.isVisible() &&
		window.isFocused() &&
		gates.get(contents)?.spend(space)
	);
}

app.on("web-contents-created", (_, contents) => {
	contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
	const gate = inputGate();
	gates.set(contents, gate);
	contents.on("input-event", (_, input) => gate.saw(input));
	contents.setWindowOpenHandler(({ url }) => {
		const link = externalUrl(url);
		if (link && spendInput(contents)) void shell.openExternal(link);
		return { action: "deny" };
	});
	// A page can't hold the window, or Quit, open.
	contents.on("will-prevent-unload", (event) => event.preventDefault());
	contents.on("will-frame-navigate", (event) => event.preventDefault());
	// Main alone sizes and places windows.
	contents.on("content-bounds-updated", (event) => event.preventDefault());
	contents.on("will-attach-webview", (event) => event.preventDefault());
});

export function createWindows() {
	let main: BrowserWindow | null = null;
	let asking = false;

	function create(options: Electron.BrowserWindowConstructorOptions) {
		return new BrowserWindow({
			...options,
			show: false,
			webPreferences: {
				preload: join(import.meta.dirname, "../preload/index.cjs"),
				sandbox: true,
				contextIsolation: true,
				nodeIntegration: false,
				disableDialogs: true,
			},
		});
	}
	const load = (window: BrowserWindow, view: string) =>
		window.loadURL(`${APP_ORIGIN}/index.html#${view}`);

	let dropdown: BrowserWindow | null = null;
	/** Built at launch and only hidden, so a click shows it at once. */
	function warmDropdown() {
		// A page can close its own window, so it is rebuilt when that happens.
		if (dropdown && !dropdown.isDestroyed()) return dropdown;
		const window = create({
			...DROPDOWN,
			...GLASS,
			vibrancy: "popover",
			type: "panel",
			frame: false,
			resizable: false,
			fullscreenable: false,
			alwaysOnTop: true,
		});
		window.setVisibleOnAllWorkspaces(true, {
			visibleOnFullScreen: true,
			// Changing the process type takes the Dock icon away.
			skipTransformProcessType: true,
		});
		window.on("blur", () => {
			if (!asking) window.hide();
		});
		void load(window, "dropdown");
		dropdown = window;
		return window;
	}
	warmDropdown();

	function showDropdown(anchor: Rectangle, view: string) {
		const { workArea } = screen.getDisplayMatching(anchor);
		const centred = anchor.x + anchor.width / 2 - DROPDOWN.width / 2;
		const right = workArea.x + workArea.width - DROPDOWN.width;
		const window = warmDropdown();
		window.setBounds({
			...DROPDOWN,
			x: Math.round(Math.max(workArea.x, Math.min(centred, right))),
			y: workArea.y,
		});
		void load(window, view);
		window.show();
	}

	function open(view = "window") {
		if (dropdown?.isDestroyed() === false) dropdown.hide();
		if (!main) {
			main = create({
				width: 1100,
				height: 760,
				minWidth: 800,
				minHeight: 500,
				title: "Scrubjay",
				...GLASS,
				vibrancy: "under-window",
				titleBarStyle: "hidden",
				trafficLightPosition: { x: 20, y: 20 },
			});
			const window = main;
			window.once("ready-to-show", () => window.show());
			window.on("closed", () => {
				main = null;
				app.dock?.hide();
			});
			void app.dock?.show();
		} else main.show();
		const loaded = load(main, view);
		app.focus({ steal: true });
		return loaded;
	}

	return {
		open,
		showDropdown,
		toggleDropdown(anchor: Rectangle) {
			if (dropdown?.isDestroyed() === false && dropdown.isVisible())
				dropdown.hide();
			else showDropdown(anchor, "dropdown");
		},
		async confirm(question: Question) {
			asking = true;
			try {
				const parent = BrowserWindow.getFocusedWindow();
				return await ask(
					(options) =>
						parent
							? dialog.showMessageBox(parent, options)
							: dialog.showMessageBox(options),
					question,
				);
			} finally {
				asking = false;
			}
		},
		/** The native file picker. Empty if closed. */
		async pick() {
			asking = true;
			try {
				const options: OpenDialogOptions = {
					properties: ["openFile", "multiSelections"],
					filters: [{ name: "Exports", extensions: ["zip"] }],
				};
				const parent = BrowserWindow.getFocusedWindow();
				const { filePaths } = await (parent
					? dialog.showOpenDialog(parent, options)
					: dialog.showOpenDialog(options));
				return filePaths;
			} finally {
				asking = false;
			}
		},
		emit<Name extends keyof typeof desktopEvents>(
			name: Name,
			payload: DesktopEvent<Name>,
		) {
			const checked = desktopEvents[name].parse(payload);
			for (const window of BrowserWindow.getAllWindows())
				if (isAppUrl(window.webContents.getURL()))
					window.webContents.send(eventChannel(name), checked);
		},
	};
}
