type Press = Pick<
	KeyboardEvent,
	"key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
>;

/** The shortcut a key press spells, or null. Which ones are safe is the app's call. */
export function accelerator(press: Press): string | null {
	if (!press.metaKey && !press.ctrlKey) return null;
	// `key` follows the keyboard layout, but Option and Shift change what it types.
	const key = /^[a-z0-9]$/i.test(press.key)
		? press.key.toUpperCase()
		: /^(?:Key|Digit)?([A-Z0-9]|F\d\d?|Space)$/.exec(press.code)?.[1];
	if (!key) return null;
	return [
		press.metaKey && "Command",
		press.ctrlKey && "Control",
		press.altKey && "Alt",
		press.shiftKey && "Shift",
		key,
	]
		.filter(Boolean)
		.join("+");
}
