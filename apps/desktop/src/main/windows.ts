import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { type DesktopEvent, desktopEvents } from "@scrubjay/core";
import {
	app,
	BrowserWindow,
	dialog,
	protocol,
	type Rectangle,
	screen,
	session,
	shell,
} from "electron";
import { eventChannel } from "../channels.ts";
import type { Question } from "./bridge.ts";
import { APP_ORIGIN, externalUrl, isAppUrl, resolveAsset } from "./urls.ts";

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
	const allowed = (permission: string) =>
		permission === "clipboard-sanitized-write";
	session.defaultSession.setPermissionRequestHandler((_, permission, done) =>
		done(allowed(permission)),
	);
	session.defaultSession.setPermissionCheckHandler((_, permission) =>
		allowed(permission),
	);
}

app.on("web-contents-created", (_, contents) => {
	contents.setWindowOpenHandler(({ url }) => {
		const link = externalUrl(url);
		if (link) void shell.openExternal(link);
		return { action: "deny" };
	});
	contents.on("will-navigate", (event) => event.preventDefault());
	contents.on("will-frame-navigate", (event) => event.preventDefault());
	contents.on("will-redirect", (event) => event.preventDefault());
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
			},
		});
	}
	const load = (window: BrowserWindow, view: string) =>
		window.loadURL(`${APP_ORIGIN}/index.html#${view}`);

	// Built at launch and only hidden, so a click shows it at once.
	const dropdown = create({
		...DROPDOWN,
		...GLASS,
		vibrancy: "popover",
		type: "panel",
		frame: false,
		resizable: false,
		fullscreenable: false,
		alwaysOnTop: true,
	});
	dropdown.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
	dropdown.on("blur", () => {
		if (!asking) dropdown.hide();
	});
	void load(dropdown, "dropdown");

	function showDropdown(anchor: Rectangle, view: string) {
		const { workArea } = screen.getDisplayMatching(anchor);
		const centred = anchor.x + anchor.width / 2 - DROPDOWN.width / 2;
		const right = workArea.x + workArea.width - DROPDOWN.width;
		dropdown.setPosition(
			Math.round(Math.max(workArea.x, Math.min(centred, right))),
			workArea.y,
		);
		void load(dropdown, view);
		dropdown.show();
	}

	function open(view = "window") {
		dropdown.hide();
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
		void load(main, view);
		app.focus({ steal: true });
	}

	return {
		open,
		showDropdown,
		toggleDropdown(anchor: Rectangle) {
			if (dropdown.isVisible()) dropdown.hide();
			else showDropdown(anchor, "dropdown");
		},
		/** A native question; only its second button says yes. */
		async confirm({ message, detail, action }: Question) {
			asking = true;
			try {
				const options: Electron.MessageBoxOptions = {
					type: "question",
					message,
					detail,
					buttons: ["Cancel", action],
					defaultId: 0,
					cancelId: 0,
				};
				const parent = BrowserWindow.getFocusedWindow();
				const { response } = parent
					? await dialog.showMessageBox(parent, options)
					: await dialog.showMessageBox(options);
				return response === 1;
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
