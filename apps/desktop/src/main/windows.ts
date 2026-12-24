import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { type DesktopEvent, desktopEvents } from "@scrubjay/core";
import { app, BrowserWindow, dialog, protocol, session, shell } from "electron";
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

app.on("web-contents-created", (_, contents) => {
	contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
	const gate = inputGate();
	contents.on("input-event", (_, input) => gate.saw(input));
	contents.setWindowOpenHandler(({ url }) => {
		const window = BrowserWindow.fromWebContents(contents);
		const link = externalUrl(url);
		if (link && window?.isVisible() && window.isFocused() && gate.spend())
			void shell.openExternal(link);
		return { action: "deny" };
	});
	// A page can't hold the window, or Quit, open.
	contents.on("will-prevent-unload", (event) => event.preventDefault());
	contents.on("will-frame-navigate", (event) => event.preventDefault());
	contents.on("will-attach-webview", (event) => event.preventDefault());
});

export function createWindows() {
	let main: BrowserWindow | null = null;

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

	function open(view = "window") {
		if (!main) {
			main = create({
				width: 1100,
				height: 760,
				minWidth: 800,
				minHeight: 500,
				title: "Scrubjay",
			});
			const window = main;
			window.once("ready-to-show", () => window.show());
			window.on("closed", () => {
				main = null;
			});
		} else main.show();
		void load(main, view);
		app.focus({ steal: true });
	}

	return {
		open,
		confirm(question: Question) {
			const parent = BrowserWindow.getFocusedWindow();
			return ask(
				(options) =>
					parent
						? dialog.showMessageBox(parent, options)
						: dialog.showMessageBox(options),
				question,
			);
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
