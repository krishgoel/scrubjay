// Starts the built app inside a probe and prints what a page can and can't do.
// Only what a test run can't have is replaced: the browser, and visible windows.
const electron = require("electron");
const { app, BrowserWindow, session, shell } = electron;
const dgram = require("node:dgram");
const http = require("node:http");
const net = require("node:net");

const opened = [];
shell.openExternal = async (url) => void opened.push(url);
app.focus = () => {};
if (app.dock) app.dock.show = async () => {};
// Nothing is ever put on screen; visibility is only remembered.
BrowserWindow.prototype.show = function () {
	this.shown = true;
};
BrowserWindow.prototype.hide = function () {
	this.shown = false;
};
BrowserWindow.prototype.isVisible = function () {
	return this.shown === true;
};
BrowserWindow.prototype.isFocused = () => true;

let tray;
const listenOn = electron.Tray.prototype.on;
electron.Tray.prototype.on = function (...args) {
	tray = this;
	return listenOn.apply(this, args);
};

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
	}`);

	const windows = BrowserWindow.getAllWindows().length;
	await js(`window.open("app://scrubjay/index.html"); window.open("https://example.invalid/scripted");
		const a = document.createElement("a"); a.href = "https://example.invalid/clicked"; a.target = "_blank"; document.body.append(a); a.click();
		location.href = "app://scrubjay/index.html?again"`);
	await sleep(500);
	result.scripted = {
		opened: opened.splice(0),
		newWindows: BrowserWindow.getAllWindows().length - windows,
		url: page.getURL(),
	};

	// A real click, then a real Enter, each asking for five links.
	const at = await js(`const b = document.createElement("button");
		b.id = "probe"; b.textContent = "open"; b.style.cssText = "position:fixed;left:10px;top:200px;width:100px;height:40px;-webkit-app-region:no-drag";
		b.onclick = () => { for (let i = 0; i < 5; i++) window.open("https://example.invalid/" + i) };
		document.body.append(b); return { x: 40, y: 220 }`);
	const mouse = { ...at, button: "left", clickCount: 1 };
	page.sendInputEvent({ type: "mouseDown", ...mouse });
	page.sendInputEvent({ type: "mouseUp", ...mouse });
	await sleep(500);
	result.click = opened.splice(0);
	await js(`document.getElementById("probe").focus()`);
	for (const type of ["keyDown", "char", "keyUp"])
		page.sendInputEvent({ type, keyCode: type === "char" ? "\r" : "Enter" });
	await sleep(500);
	result.enter = opened.splice(0);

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
	return result;
}

probe().then(
	(result) => {
		process.stdout.write(`SMOKE ${JSON.stringify(result)}\n`, () =>
			app.exit(0),
		);
	},
	(error) => {
		console.error(error);
		app.exit(1);
	},
);
