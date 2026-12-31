import { join } from "node:path";
import {
	app,
	dialog,
	ipcMain,
	Menu,
	powerMonitor,
	safeStorage,
	shell,
} from "electron";
import { CALL } from "../channels.ts";
import { createAccount, readConfig } from "./auth/account.ts";
import { OPENAI } from "./auth/openai.ts";
import { createProject } from "./auth/project.ts";
import { createStore } from "./auth/store.ts";
import { createBridge, type Handlers, senderOf } from "./bridge.ts";
import { createApproval } from "./connect/approve.ts";
import { createConnect } from "./connect/index.ts";
import { createImports } from "./imports.ts";
import { confirmed } from "./library/confirmed.ts";
import { database } from "./library/database.ts";
import { reads } from "./library/reads.ts";
import { writes } from "./library/writes.ts";
import { counted, guardQuit } from "./quit.ts";
import { createSettings } from "./settings.ts";
import { createSync } from "./sync/app.ts";
import { spawnReader } from "./sync/electron.ts";
import { createReader } from "./sync/reader.ts";
import { send } from "./sync/send.ts";
import { accountKey } from "./sync/state.ts";
import { appMenu, createTray } from "./tray.ts";
import { APP_ORIGIN } from "./urls.ts";
import {
	createWindows,
	cutNetwork,
	lockDown,
	registerAppScheme,
	spendInput,
} from "./windows.ts";

/** A link can be what launched the app, so it waits here until there is a taker. */
const early: string[] = [];
let openLink = (url: string) => void early.push(url);
app.on("open-url", (event, url) => {
	event.preventDefault();
	openLink(url);
});

async function start() {
	await app.whenReady();
	app.dock?.hide();
	lockDown(join(import.meta.dirname, "../renderer"));

	const windows = createWindows();
	// No reload or developer tools in the menu.
	Menu.setApplicationMenu(
		Menu.buildFromTemplate([
			{ label: app.name, submenu: appMenu(windows) },
			{ role: "editMenu" },
			{ role: "windowMenu" },
		]),
	);
	const connect = createConnect(app.getPath("home"));
	const settings = createSettings(
		join(app.getPath("userData"), "settings.json"),
		// An unpackaged app would register Electron itself as the login item.
		(openAtLogin) => {
			if (app.isPackaged) app.setLoginItemSettings({ openAtLogin });
		},
	);
	// The build's own (see .env.example), or the one the owner types in.
	const built = readConfig(
		import.meta.env.MAIN_VITE_SUPABASE_URL,
		import.meta.env.MAIN_VITE_SUPABASE_KEY,
	);
	const google = !!built && import.meta.env.MAIN_VITE_GOOGLE_SIGN_IN === "true";
	const project = createProject(app.getPath("userData"), built, google);
	const account = createAccount({
		provider: OPENAI,
		google,
		store: createStore(app.getPath("userData"), safeStorage),
		config: project.current,
		builtIn: !!built,
		openBrowser: (url) => shell.openExternal(url),
		onChange: (state) => {
			windows.emit("auth.changed", state);
			if (state.signedIn) sync.start();
			else imports.cancel();
		},
	});
	app.on("will-quit", account.cancel);
	const library = database(account.send);
	const changed = () => windows.emit("data.changed", {});
	const asked = confirmed(library, changed);
	const sync = createSync({
		home: app.getPath("home"),
		data: app.getPath("userData"),
		owner: account.localOwner,
		project: () => project.current()?.url ?? null,
		built: built?.url ?? null,
		call: library.call,
		emit: (name, value) => windows.emit(name, value),
		reader: createReader({ spawn: spawnReader }),
	});
	app.on("will-quit", sync.stop);
	const imports = createImports({
		pick: windows.pick,
		// Its own, since cancelling an import closes it.
		reader: createReader({ spawn: spawnReader }),
		send,
		call: library.call,
		account: () => {
			const [who, url] = [account.localOwner(), project.current()?.url];
			return who && url ? accountKey(url, who) : undefined;
		},
		emit: (progress) => windows.emit("sync.progress", progress),
		changed: () => windows.emit("data.changed", {}),
	});
	app.on("will-quit", imports.cancel);
	// One box at a time: a page can send links as fast as it likes.
	let telling = false;
	const approval = createApproval({
		get serverUrl() {
			const now = project.current();
			return now && `${now.url}/functions/v1/mcp`;
		},
		account,
		openBrowser: (url) => shell.openExternal(url),
		// The page lists the request, for a window too new to hear the event.
		show: (request) =>
			void windows.open("connected").then(() => {
				windows.emit("data.changed", {});
				windows.emit("connect.requested", request);
			}),
		changed: () => windows.emit("data.changed", {}),
		tell: (message) => {
			if (telling) return;
			telling = true;
			void dialog.showMessageBox({ message }).finally(() => {
				telling = false;
			});
		},
	});
	const saves = counted({ ...writes(library, changed), ...asked.handlers });
	const handlers: Handlers = {
		...connect.handlers,
		...reads(library),
		...saves.handlers,
		...sync.handlers,
		...imports.handlers,
		...approval.handlers,
		...project.handlers(account),
		"auth.state": async () => account.state(),
		"auth.signIn": ({ provider }) => account.signIn(provider),
		"auth.cancel": async () => {
			account.cancel();
			return {};
		},
		"auth.signOut": async () => {
			const { revoked, removed } = await account.signOut();
			const left = [
				!removed &&
					"The saved sign-in couldn't be removed from this Mac, so it may return after a restart. Check the disk and keychain access. If you are signed in again after a restart, sign out then.",
				!revoked &&
					"OpenAI or your server didn't confirm the sign-out. Scrubjay tries again when it next starts; you can also disconnect it in ChatGPT's settings.",
			].filter(Boolean);
			if (left.length)
				void dialog.showMessageBox({
					message: removed
						? "Signed out on this Mac"
						: "Sign-out isn't complete",
					detail: left.join("\n\n"),
				});
			return {};
		},
		"settings.get": async () => settings.get(),
		"settings.save": (next) => settings.save(next),
	};
	const bridge = createBridge({
		handlers,
		describe: {
			...connect.describe,
			...asked.describe,
			...approval.describe,
			...imports.describe,
			...project.describe(() => account.state().signedIn),
		},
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
	// A choice in the menu is a person's own.
	// Kept: a collected Tray takes its menu, and Quit, with it.
	const tray = createTray(windows, (name, input) =>
		bridge(
			{ url: `${APP_ORIGIN}/`, isMainFrame: true, spendInput: () => true },
			name,
			input,
		),
	);
	app.on("will-quit", () => tray.destroy());
	guardQuit({
		app,
		power: powerMonitor,
		running: () => [
			...sync.running(),
			...imports.running(),
			...saves.running(),
		],
		ask: (options) => dialog.showMessageBox(options),
	});
	sync.start();

	openLink = (url) => void approval.open(url);
	for (const url of early.splice(0)) openLink(url);

	app.on("second-instance", () => windows.open());
	app.on("activate", () => windows.open());
}

registerAppScheme();
cutNetwork();
// The app lives in the menu bar, with or without windows.
app.on("window-all-closed", () => {});
if (app.requestSingleInstanceLock()) void start();
else app.quit();
