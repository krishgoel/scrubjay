/**
 * Puts text on the clipboard, and can do nothing else with it. The async
 * clipboard API needs a permission this app denies to every page. The copy
 * command needs none, works only straight after a click or a key, and can't read.
 */
export function copyText(text: string) {
	let put = false;
	const onCopy = (event: ClipboardEvent) => {
		if (!event.clipboardData) return;
		event.preventDefault();
		event.clipboardData.setData("text/plain", text);
		put = true;
	};
	document.addEventListener("copy", onCopy);
	try {
		if (!document.execCommand("copy") || !put) throw new Error("Not copied.");
	} finally {
		document.removeEventListener("copy", onCopy);
	}
}
