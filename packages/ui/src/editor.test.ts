import { expect, test } from "bun:test";
import { escapeForm } from "./editor.tsx";

function press(changed: boolean, escapeCancels = false, isComposing = false) {
	const seen = { stopped: false, cancelled: false };
	escapeForm(
		{
			stopPropagation: () => {
				seen.stopped = true;
			},
			nativeEvent: { isComposing },
		},
		{ changed, escapeCancels },
		() => {
			seen.cancelled = true;
		},
	);
	return seen;
}

test("Escape never throws away long typing, and never leaves the page", () => {
	expect(press(true)).toEqual({ stopped: true, cancelled: false });
	expect(press(false)).toEqual({ stopped: true, cancelled: true });
	// The title and project form says Escape may cancel.
	expect(press(true, true).cancelled).toBe(true);
	// While composing, Escape belongs to the input method.
	expect(press(false, true, true)).toEqual({
		stopped: true,
		cancelled: false,
	});
});
