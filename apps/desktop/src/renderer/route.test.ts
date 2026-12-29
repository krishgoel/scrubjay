import { afterEach, expect, test } from "bun:test";
import { onRouteAsked } from "./route.ts";

const real = globalThis.window;
afterEach(() => {
	globalThis.window = real;
});

/** What opening the window at `hash` asks of it. */
function at(hash: string) {
	const asked: unknown[] = [];
	globalThis.window = {
		location: { hash },
		history: { replaceState: () => {} },
		addEventListener: () => {},
		removeEventListener: () => {},
		dispatchEvent: (event: Event) => asked.push(event.type),
	} as never;
	onRouteAsked((route) => asked.push(route.view))();
	return asked;
}

test("the menu can ask for a place, search or a new note", () => {
	expect(at("#settings")).toEqual(["settings"]);
	expect(at("#connected")).toEqual(["connected"]);
	expect(at("#search")).toEqual(["scrubjay:search"]);
	expect(at("#new-note")).toEqual(["scrubjay:new-note"]);
});

test("the panel's address and anything else ask for nothing", () => {
	for (const hash of ["#dropdown", "#window", "#toString", "#__proto__", ""])
		expect(at(hash)).toEqual([]);
});
