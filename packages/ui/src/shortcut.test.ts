import { expect, test } from "bun:test";
import { accelerator } from "./shortcut.ts";

const press = (key: string, code: string, held: string) =>
	accelerator({
		key,
		code,
		metaKey: held.includes("cmd"),
		ctrlKey: held.includes("ctrl"),
		altKey: held.includes("alt"),
		shiftKey: held.includes("shift"),
	});

test("a key press is written as the shortcut the app expects", () => {
	expect(press("˚", "KeyK", "cmd alt")).toBe("Command+Alt+K");
	expect(press("!", "Digit1", "ctrl shift")).toBe("Control+Shift+1");
	expect(press(" ", "Space", "cmd shift")).toBe("Command+Shift+Space");
	// A French layout types "a" on the key US keyboards call Q.
	expect(press("a", "KeyQ", "cmd shift")).toBe("Command+Shift+A");
});

test("typing and moving around are not shortcuts", () => {
	expect(press("k", "KeyK", "shift")).toBeNull();
	expect(press("Enter", "Enter", "")).toBeNull();
	expect(press("Tab", "Tab", "shift")).toBeNull();
	expect(press("Meta", "MetaLeft", "cmd")).toBeNull();
});
