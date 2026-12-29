import type { Route } from "@scrubjay/ui";

/** What the menu asks the window to do rather than a place to show. */
const ACTIONS: Record<string, string> = {
	search: "scrubjay:search",
	"new-note": "scrubjay:new-note",
};

/**
 * Main names a place in the address: the menu, or a link from an AI. Calls `go`
 * for a place; search and a new note are events, which the window listens for.
 */
export function onRouteAsked(go: (route: Route) => void) {
	const fromMain = () => {
		const view = window.location.hash.slice(1);
		const action = Object.hasOwn(ACTIONS, view) ? ACTIONS[view] : undefined;
		if (!action && view !== "settings" && view !== "connected") return;
		// Cleared, so asking again is heard.
		window.history.replaceState(null, "", "#window");
		if (action) window.dispatchEvent(new Event(action));
		else go({ view } as Route);
	};
	fromMain();
	window.addEventListener("hashchange", fromMain);
	return () => window.removeEventListener("hashchange", fromMain);
}
