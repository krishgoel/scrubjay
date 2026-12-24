import { afterEach, expect, test } from "bun:test";
import { copyText } from "./copy.ts";

/** A page whose copy command is allowed, or refused as it is without a click. */
function page(allowed: boolean) {
	const written: [string, string][] = [];
	const listeners = new Set<(event: unknown) => void>();
	const event = {
		preventDefault() {},
		clipboardData: {
			setData: (type: string, value: string) => written.push([type, value]),
		},
	};
	globalThis.document = {
		addEventListener: (_: string, listener: never) => listeners.add(listener),
		removeEventListener: (_: string, listener: never) =>
			listeners.delete(listener),
		execCommand: (command: string) => {
			if (command !== "copy") throw new Error(`ran ${command}`);
			if (allowed) for (const listener of listeners) listener(event);
			return allowed;
		},
	} as unknown as Document;
	return { written, listeners };
}
afterEach(() => {
	Reflect.deleteProperty(globalThis, "document");
});

test("writes the text as plain text, once, and stops listening", () => {
	const { written, listeners } = page(true);
	copyText("<b>https://project.example/mcp</b>");
	expect(written).toEqual([
		["text/plain", "<b>https://project.example/mcp</b>"],
	]);
	expect(listeners.size).toBe(0);
});

test("says so when the page isn't allowed to copy", () => {
	const { written, listeners } = page(false);
	expect(() => copyText("x")).toThrow();
	expect(written).toEqual([]);
	expect(listeners.size).toBe(0);
});
