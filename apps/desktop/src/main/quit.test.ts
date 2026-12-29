// Quitting while work is running, over stand-ins for the app, macOS and the question.
import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { counted, guardQuit, type Work } from "./quit.ts";

const importing: Work = {
	doing: "importing your ChatGPT export",
	ifQuit: "Import it again.",
};

function setup() {
	const work: Work[] = [];
	const asked: { message: string; detail: string; buttons: string[] }[] = [];
	let answer = (_: number) => {};
	let quit = 0;
	let cancelled = false;
	const power = new EventEmitter();
	const app = Object.assign(new EventEmitter(), {
		focus: () => {},
		/** As Electron does: the app is gone unless a listener stops it. */
		quit: () => {
			let stopped = false;
			app.emit("before-quit", {
				preventDefault: () => {
					stopped = true;
				},
			});
			if (!stopped && !cancelled) quit++;
		},
	});
	guardQuit({
		app,
		power,
		running: () => work,
		ask: (options) => {
			asked.push(options);
			return new Promise((done) => {
				answer = (response) => done({ response });
			});
		},
	});
	const press = async (button: number) => {
		answer(button);
		await Bun.sleep(0);
	};
	return {
		app,
		power,
		work,
		asked,
		press,
		quits: () => quit,
		cancelQuit: (cancel: boolean) => {
			cancelled = cancel;
		},
	};
}

test("with nothing running, it quits at once", () => {
	const { app, asked, quits } = setup();
	app.quit();
	expect([asked.length, quits()]).toEqual([0, 1]);
});

test("busy, it names what is running and what quitting does", () => {
	const { app, work, asked, quits } = setup();
	work.push(importing, { doing: "syncing Codex", ifQuit: "Sync carries on." });
	app.quit();
	expect(quits()).toBe(0);
	expect(asked[0]).toMatchObject({
		message:
			"Scrubjay is still importing your ChatGPT export and syncing Codex.",
		detail: "Import it again. Sync carries on.",
		buttons: ["Keep Running", "Quit Anyway"],
		defaultId: 0,
		cancelId: 0,
	});
});

test("Keep Running stays, and a later quit asks again", async () => {
	const { app, work, asked, press, quits } = setup();
	work.push(importing);
	app.quit();
	await press(0);
	expect([quits(), work.length]).toEqual([0, 1]);
	app.quit();
	expect(asked.length).toBe(2);
});

test("Quit Anyway quits, even if the work has finished meanwhile", async () => {
	const { app, work, press, quits } = setup();
	work.push(importing);
	app.quit();
	work.length = 0;
	await press(1);
	expect(quits()).toBe(1);
});

test("however often Quit is pressed, there is one question", () => {
	const { app, work, asked, quits } = setup();
	work.push(importing);
	app.quit();
	app.quit();
	app.quit();
	expect([asked.length, quits()]).toEqual([1, 0]);
});

test("a shutdown, restart or logout is never held up", () => {
	const { power, work, asked, quits } = setup();
	work.push(importing);
	power.emit("shutdown");
	expect([asked.length, quits()]).toEqual([0, 1]);
});

test("a shutdown while the question is open goes ahead", () => {
	const { app, power, work, quits } = setup();
	work.push(importing);
	app.quit();
	power.emit("shutdown");
	expect(quits()).toBe(1);
});

test("a cancelled shutdown leaves the next busy quit protected", () => {
	const { app, power, work, asked, quits, cancelQuit } = setup();
	work.push(importing);
	cancelQuit(true);
	power.emit("shutdown");
	cancelQuit(false);
	app.quit();
	expect([asked.length, quits()]).toEqual([1, 0]);
});

test("a save counts from its start until its answer, however it ends", async () => {
	let finish = () => {};
	let fail = () => {};
	const saves = counted({
		"record.save": () =>
			new Promise((done) => {
				finish = () => done({} as never);
			}),
		"notes.save": () =>
			new Promise((_, no) => {
				fail = () => no(new Error("no"));
			}),
	});
	expect(saves.running()).toEqual([]);
	const one = saves.handlers["record.save"]?.({} as never);
	const two = saves.handlers["notes.save"]?.({} as never);
	finish();
	await one;
	expect(saves.running()[0]?.doing).toBe("saving to your library");
	fail();
	await expect(two).rejects.toThrow("no");
	expect(saves.running()).toEqual([]);
});
