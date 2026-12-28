// Starts the built app inside a probe and prints what a page can and can't do.
// Only what a test run can't have is replaced: the browser, and visible windows.
const electron = require("electron");
const { app, BrowserWindow, dialog, globalShortcut, session, shell } = electron;
const dgram = require("node:dgram");
const http = require("node:http");
const net = require("node:net");
const { join } = require("node:path");
const { spawn } = require("node:child_process");

// A test run never takes the keyboard from whoever is at this Mac. The stubbed
// show and focus below are what see to that: the app's dock.hide() undoes this
// policy. The count catches an activation that gets past them.
app.setActivationPolicy?.("prohibited");
let activated = 0;
app.on("did-become-active", () => activated++);
// A second launch only has to show that it leaves.
const second = process.env.SCRUBJAY_SECOND === "1";

// Nothing may reach the screen, even when the app under test is broken.
const fail = (error) => {
	console.error(error);
	app.exit(1);
};
process.on("uncaughtException", fail);
dialog.showErrorBox = () => {};
dialog.showMessageBox = async () => ({ response: 0 });
const hidden = { show: false };
app.on("web-contents-created", (_, contents) => {
	const set = contents.setWindowOpenHandler.bind(contents);
	set(() => ({ action: "allow", overrideBrowserWindowOptions: hidden }));
	contents.setWindowOpenHandler = (handler) =>
		set((details) => {
			const reply = handler(details);
			return reply.action === "allow"
				? { ...reply, overrideBrowserWindowOptions: hidden }
				: reply;
		});
});
let created = 0;
app.on("browser-window-created", () => created++);
app.on("web-contents-created", (_, contents) => {
	contents.on("did-create-window", (window) => window.destroy());
});

// Never a real shortcut or login item on this Mac.
globalShortcut.register = () => true;
globalShortcut.unregister = () => {};
let loginItems = 0;
app.setLoginItemSettings = () => loginItems++;
const workspaces = [];
const onAll = BrowserWindow.prototype.setVisibleOnAllWorkspaces;
BrowserWindow.prototype.setVisibleOnAllWorkspaces = function (...args) {
	workspaces.push(args[1]);
	return onAll.apply(this, args);
};

// The app's own idea of home is the throwaway profile.
app.setPath("home", app.getPath("userData"));

const opened = [];
shell.openExternal = async (url) => void opened.push(url);
let focusTaken = 0;
app.focus = () => focusTaken++;
if (app.dock) app.dock.show = async () => {};
// Nothing is ever put on screen; visibility is only remembered.
let visible = true;
let focused = true;
BrowserWindow.prototype.show = function () {
	this.shown = true;
};
BrowserWindow.prototype.hide = function () {
	this.shown = false;
};
BrowserWindow.prototype.showInactive = () => {};
BrowserWindow.prototype.focus = () => {};
BrowserWindow.prototype.isVisible = function () {
	return visible && this.shown === true;
};
BrowserWindow.prototype.isFocused = () => focused;

// Nothing answers questions yet, so starting one is made up here, as is a
// meeting with a memory nobody has approved.
const at = "2026-03-01T10:00:00Z";
const meeting = {
	id: "rec_000000000001",
	source: "pocket",
	started_at: at,
	ended_at: null,
	title: "Invented",
	participants: [],
	url: null,
	parts: [],
};
const memory = {
	id: "mem_000000000001",
	statement: "Unsure",
	status: "proposed",
};
const summary = {
	id: "note_000000000001",
	kind: "summary",
	title: "Invented summary",
	body: "Body",
	day: null,
	record_id: null,
	version: 1,
	written_by: "owner",
	created_at: at,
	updated_at: at,
	history: [],
};
const calls = [];
const handle = electron.ipcMain.handle.bind(electron.ipcMain);
electron.ipcMain.handle = (channel, listener) =>
	handle(channel, (event, name, input) => {
		calls.push(name);
		if (name === "server.state")
			return { ok: true, value: { from: "build", host: "built.example" } };
		if (name === "ask.start") return { ok: true, value: { askId: "smoke" } };
		if (name === "notes.get") return { ok: true, value: { note: summary } };
		if (name === "record.get")
			return {
				ok: true,
				value: { record: meeting, notes: [], memories: [memory] },
			};
		return listener(event, name, input);
	});

let tray;
const listenOn = electron.Tray.prototype.on;
electron.Tray.prototype.on = function (...args) {
	tray = this;
	return listenOn.apply(this, args);
};

// The screens are behind sign-in, which a test can't do: an allowed auth.state
// says signed in. A refused one stays refused.
const handleSignedIn = electron.ipcMain.handle.bind(electron.ipcMain);
electron.ipcMain.handle = (channel, run) =>
	handleSignedIn(channel, async (event, name, input) => {
		const reply = await run(event, name, input);
		return name === "auth.state" && reply.ok
			? { ...reply, value: { signedIn: true, email: null } }
			: reply;
	});

require("../out/main/index.js");

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const listen = (server) =>
	new Promise((done) => server.listen(0, "127.0.0.1", done));

async function probe() {
	await app.whenReady();
	app.emit("activate");
	await sleep(1500);
	const window = BrowserWindow.getAllWindows().find((w) =>
		w.webContents.getURL().endsWith("#window"),
	);
	const page = window.webContents;
	const js = (code) =>
		page.executeJavaScript(`(async () => { ${code} })()`, false);
	const result = {};
	const dropdown = () =>
		BrowserWindow.getAllWindows().find((w) =>
			w.webContents.getURL().endsWith("#dropdown"),
		);
	// Hiding and showing keeps the page; a page closing itself doesn't end it.
	const first = dropdown();
	await first.webContents.executeJavaScript("window.kept = 1");
	tray.emit("click");
	await sleep(500);
	tray.emit("click");
	await sleep(500);
	result.reshownPage = await first.webContents.executeJavaScript("window.kept");
	await first.webContents.executeJavaScript("window.close()");
	await sleep(500);
	const closed = first.isDestroyed();
	tray.emit("click");
	await sleep(1500);
	result.dropdown = { closed, rebuilt: dropdown()?.isVisible() === true };
	result.skipTransform = workspaces.map((o) => o.skipTransformProcessType);
	dropdown().emit("blur");
	result.hiddenOnBlur = !dropdown().isVisible();

	// A real click in the dropdown while it is hidden does nothing.
	const below = dropdown();
	below.hide();
	await below.webContents.executeJavaScript(`
		const b = document.createElement("button");
		b.textContent = "x"; b.style.cssText = "position:fixed;left:0;top:200px;width:100px;height:40px;-webkit-app-region:no-drag";
		window.asked = [];
		const say = (p) => p.then(() => asked.push("ran"), (e) => asked.push(e.message));
		b.onclick = () => { window.open("https://example.invalid/hidden"); say(window.scrubjay.call("app.openWindow", {})); say(window.scrubjay.call("settings.save", { openAtLogin: true, searchShortcut: null })); };
		document.body.append(b); 1`);
	for (const type of ["mouseDown", "mouseUp"])
		below.webContents.sendInputEvent({
			type,
			x: 40,
			y: 220,
			button: "left",
			clickCount: 1,
		});
	await sleep(500);
	result.hidden = {
		openWindow: await below.webContents.executeJavaScript("window.asked"),
		opened: opened.splice(0),
	};

	const metric = app
		.getAppMetrics()
		.find((m) => m.pid === page.getOSProcessId());
	const prefs = page.getLastWebPreferences();
	result.process = {
		sandboxed: metric.sandboxed,
		contextIsolation: prefs.contextIsolation,
		nodeIntegration: prefs.nodeIntegration,
		disableDialogs: prefs.disableDialogs,
	};
	const taken = focusTaken;
	result.page = await js(`return {
		require: typeof require, process: typeof process,
		bridge: Object.keys(window.scrubjay),
		inline: (() => { const s = document.createElement("script"); s.textContent = "window.ran = 1"; document.head.append(s); return window.ran ?? "blocked" })(),
		fetchSelf: await fetch(location.href).then(() => "allowed", () => "blocked"),
		refused: await new Promise((done) => {
			addEventListener("securitypolicyviolation", (e) => e.blockedURI.includes("example.invalid") && done(e.effectiveDirective));
			fetch("https://example.invalid").catch(() => setTimeout(() => done("by the network"), 300));
		}),
		notify: await Notification.requestPermission(),
		permissions: [Notification.permission, (await navigator.permissions.query({ name: "geolocation" })).state],
		openWindow: await window.scrubjay.call("app.openWindow", {}).then(() => "ran", (e) => e.message),
	}`);

	result.focusTaken = focusTaken - taken;

	const before = created;
	await js(`window.open("app://scrubjay/index.html"); window.open("https://example.invalid/scripted");
		const a = document.createElement("a"); a.href = "https://example.invalid/clicked"; a.target = "_blank"; document.body.append(a); a.click();
		location.href = "app://scrubjay/index.html?again"`);
	await sleep(500);
	result.scripted = {
		opened: opened.splice(0),
		newWindows: created - before,
		url: page.getURL(),
	};

	// A slow click, then a held Enter, each asking for five links.
	const at = await js(`const b = document.createElement("button");
		b.id = "probe"; b.textContent = "open"; b.style.cssText = "position:fixed;left:10px;top:200px;width:100px;height:40px;-webkit-app-region:no-drag";
		b.onclick = () => { for (let i = 0; i < 5; i++) window.open("https://example.invalid/" + i) };
		document.body.append(b); return { x: 40, y: 220 }`);
	const mouse = { ...at, button: "left", clickCount: 1 };
	const click = async (held = 0) => {
		page.sendInputEvent({ type: "mouseDown", ...mouse });
		await sleep(held);
		page.sendInputEvent({ type: "mouseUp", ...mouse });
		await sleep(500);
		return opened.splice(0);
	};
	result.click = await click(1500);
	visible = false;
	result.unseen = await click();
	visible = true;
	focused = false;
	result.unfocused = await click();
	focused = true;
	await js(`document.getElementById("probe").focus()`);
	const key = (type, modifiers = []) =>
		page.sendInputEvent({
			type,
			keyCode: type === "char" ? "\r" : "Enter",
			modifiers,
		});
	key("keyDown");
	key("char");
	for (let i = 0; i < 5; i++) {
		await sleep(100);
		key("keyDown", ["isautorepeat"]);
		key("char", ["isautorepeat"]);
	}
	key("keyUp");
	await sleep(500);
	result.enter = opened.splice(0);

	await js(`window.asked = []; document.getElementById("probe").onclick = () => {
		for (let i = 0; i < 3; i++) window.scrubjay.call("app.openWindow", {}).then(() => asked.push("ran"), (e) => asked.push(e.message));
	}`);
	await click();
	result.openClick = await js("return window.asked.sort()");
	await js(`document.getElementById("probe").onclick = null`);

	// A page can't size or place its own window.
	const bounds = () => JSON.stringify([window.getBounds(), below.getBounds()]);
	const was = bounds();
	for (const contents of [page, below.webContents])
		await contents.executeJavaScript(
			"window.resizeTo(1400, 900); window.moveTo(0, 0); 1",
		);
	await sleep(500);
	result.boundsKept = bounds() === was;

	// Settings are saved by a click or Space, never by script alone.
	const save = `window.scrubjay.call("settings.save", { openAtLogin: true, searchShortcut: "Command+Alt+Shift+F19" })`;
	result.scriptedSave = await js(
		`return ${save}.then(() => "ran", (e) => e.message)`,
	);
	await js(`window.saved = []; const b = document.getElementById("probe");
		b.onclick = () => { window.open("https://example.invalid/space"); ${save}.then(() => saved.push("ran"), (e) => saved.push(e.message)); };
		b.focus()`);
	for (const type of ["keyDown", "keyUp"])
		page.sendInputEvent({ type, keyCode: "Space" });
	await sleep(500);
	result.space = {
		saved: await js("return window.saved"),
		opened: opened.splice(0),
	};
	result.loginItems = loginItems;

	// Space saves settings and nothing else; a click reaches the real describer.
	const ask = `window.answers = []; const b = document.getElementById("probe");
		const say = (p) => p.then(() => answers.push("ran"), (e) => answers.push(e.message));
		b.onclick = () => { say(window.scrubjay.call("app.openWindow", {})); say(window.scrubjay.call("connect.applyInstructions", { target: "codex" })); };
		b.focus()`;
	await js(ask);
	for (const type of ["keyDown", "keyUp"])
		page.sendInputEvent({ type, keyCode: "Space" });
	await sleep(500);
	result.spaceElsewhere = await js("return window.answers.sort()");
	await js(
		`window.answers = []; document.getElementById("probe").onclick = () => window.scrubjay.call("connect.applyInstructions", { target: "codex" }).then(() => answers.push("ran"), (e) => answers.push(e.message))`,
	);
	await click();
	result.question = await js("return window.answers");

	for (const [media, scheme] of [
		["reduce", "light"],
		["reduce", "dark"],
		["no-preference", "dark"],
	]) {
		if (!page.debugger.isAttached()) page.debugger.attach();
		await page.debugger.sendCommand("Emulation.setEmulatedMedia", {
			features: [
				{ name: "prefers-reduced-transparency", value: media },
				{ name: "prefers-color-scheme", value: scheme },
			],
		});
		result[`body ${media} ${scheme}`] = await js(
			"return getComputedStyle(document.body).backgroundColor",
		);
	}
	page.debugger.detach();

	// A second launch leaves, and brings the first one forward.
	const before2 = focusTaken;
	const code = await new Promise((done) =>
		spawn(
			process.execPath,
			[__filename, `--user-data-dir=${app.getPath("userData")}`],
			{
				env: { ...process.env, SCRUBJAY_SECOND: "1" },
				stdio: "ignore",
			},
		).on("exit", done),
	);
	await sleep(500);
	result.secondLaunch = { code, broughtForward: focusTaken - before2 };

	// The real screens, and the route a menu or the dropdown asks for.
	const text = () =>
		js(
			`await new Promise((r) => setTimeout(r, 700)); return document.body.innerText`,
		);
	await js(
		`window.blocked = []; addEventListener("securitypolicyviolation", (e) => blocked.push(e.effectiveDirective))`,
	);
	const start = await text();
	result.screens = {
		sections: ["Activity", "Meetings", "Memory", "Settings"].every((name) =>
			start.includes(name),
		),
		unavailable: start.includes("Couldn't load"),
		dropdownSearch: await below.webContents.executeJavaScript(
			`!!document.querySelector('input[aria-label="Search or ask"]')`,
		),
	};
	const heading = () =>
		js(
			`await new Promise((r) => setTimeout(r, 700)); return document.querySelector("h1")?.textContent`,
		);
	// The menu's Settings.
	await window.loadURL("app://scrubjay/index.html#settings");
	result.screens.menu = await heading();
	await js(
		`[...document.querySelectorAll("nav button")].find((b) => b.textContent === "Meetings").click()`,
	);
	await window.loadURL("app://scrubjay/index.html#settings");
	result.screens.menuAgain = await heading();
	await js(
		`[...document.querySelectorAll("nav button")].find((b) => b.textContent === "Meetings").click()`,
	);
	// The dropdown's own Settings button, with a real click.
	below.show();
	const spot = await below.webContents.executeJavaScript(
		`(() => { const r = document.querySelector('button[aria-label="Settings"]').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`,
	);
	for (const type of ["mouseDown", "mouseUp"])
		below.webContents.sendInputEvent({
			type,
			...spot,
			button: "left",
			clickCount: 1,
		});
	result.screens.dropdown = await heading();
	for (const signedIn of [false, true]) {
		page.send("scrubjay:event:auth.changed", { signedIn, email: null });
		result.screens[signedIn ? "signedIn" : "signedOut"] = (
			await text()
		).includes("Continue with ChatGPT");
	}
	// A memory beside a meeting says when it isn't approved.
	await below.webContents.executeJavaScript(
		`localStorage.setItem("scrubjay:route", JSON.stringify({ view: "record", id: "${meeting.id}" }))`,
	);
	result.screens.unapproved = (await text()).includes("Unsure\nNew");
	// A summary with no meeting yet says why it can't be edited.
	await below.webContents.executeJavaScript(
		`localStorage.setItem("scrubjay:route", JSON.stringify({ view: "note", id: "${summary.id}" }))`,
	);
	result.screens.unlinked = {
		why: (await text()).includes("once its meeting is imported"),
		editable: await js(
			`return [...document.querySelectorAll("button")].some((b) => b.textContent === "Edit" && !b.disabled)`,
		),
	};
	result.screens.blocked = await js("return window.blocked");

	// Escape empties the search, cancels a running answer and puts the dropdown
	// away. While an input method is composing it does none of that.
	const inDropdown = (code) =>
		dropdown().webContents.executeJavaScript(
			`(() => { const box = document.querySelector('input[aria-label="Search or ask"]'); ${code} })()`,
		);
	below.show();
	await sleep(500);
	await inDropdown("box.focus()");
	for (const keyCode of ["h", "i"])
		below.webContents.sendInputEvent({ type: "char", keyCode });
	await sleep(500);
	await inDropdown(
		`[...document.querySelectorAll("button")].find((b) => b.textContent.startsWith("Ask")).click()`,
	);
	await sleep(500);
	await inDropdown(
		`box.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true }))`,
	);
	await sleep(500);
	result.composing = {
		open: !below.isDestroyed() && below.isVisible(),
		query: await inDropdown("return box.value"),
		cancelled: calls.includes("ask.cancel"),
	};
	below.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
	await sleep(500);
	result.escape = {
		closed: below.isDestroyed(),
		cancelled: calls.includes("ask.cancel"),
	};
	tray.emit("click");
	await sleep(1500);
	result.escape.reopenedQuery = await inDropdown("return box.value");

	// A page that isn't the app's, holding the same bridge.
	const other = new BrowserWindow({
		show: false,
		webPreferences: {
			preload: join(__dirname, "../out/preload/index.cjs"),
			sandbox: true,
		},
	});
	await other.loadURL("data:text/html,other");
	result.foreign = await other.webContents.executeJavaScript(
		`window.scrubjay.call("auth.state", {}).then(() => "ran", (e) => e.message)`,
	);
	other.destroy();

	const udp = dgram.createSocket("udp4");
	const tcp = net.createServer((socket) => socket.destroy());
	const hits = { udp: 0, tcp: 0 };
	udp.on("message", () => hits.udp++);
	tcp.on("connection", () => hits.tcp++);
	await new Promise((done) => udp.bind(0, "127.0.0.1", done));
	await listen(tcp);
	await js(`const p = new RTCPeerConnection({ iceServers: [
			{ urls: "stun:127.0.0.1:${udp.address().port}" },
			{ urls: "turn:127.0.0.1:${tcp.address().port}?transport=tcp", username: "u", credential: "c" },
		] });
		p.createDataChannel("x"); await p.setLocalDescription(await p.createOffer());
		await new Promise((r) => setTimeout(r, 2000))`);
	result.webrtc = hits;

	const server = http.createServer((_, response) => response.end("ok"));
	await listen(server);
	const local = `http://localhost:${server.address().port}`;
	const status = (run) =>
		run(local).then(
			(response) => response.status,
			() => "no name lookup",
		);
	result.network = {
		main: await status(fetch),
		chromium: await status((url) => electron.net.fetch(url)),
	};

	let prevented = false;
	page.emit("will-attach-webview", {
		preventDefault: () => (prevented = true),
	});
	result.webviewPrevented = prevented;

	session.defaultSession.on("will-download", (event) => {
		result.downloadPrevented = event.defaultPrevented;
		event.preventDefault();
	});
	await js(
		`const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["x"])); a.download = "x.command"; document.body.append(a); a.click()`,
	);
	await sleep(500);

	await js(
		`addEventListener("beforeunload", (e) => { e.preventDefault(); e.returnValue = "no" })`,
	);
	page.sendInputEvent({ type: "mouseDown", ...mouse });
	page.sendInputEvent({ type: "mouseUp", ...mouse });
	await sleep(300);
	window.close();
	await sleep(500);
	result.closedDespitePage = window.isDestroyed();
	result.activated = activated;
	return result;
}

if (second) setTimeout(() => app.exit(3), 5000);
else
	probe().then((result) => {
		process.stdout.write(`SMOKE ${JSON.stringify(result)}\n`, () =>
			app.exit(0),
		);
	}, fail);
