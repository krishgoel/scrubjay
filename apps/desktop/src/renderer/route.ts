import type { Route } from "@scrubjay/ui";

// The dropdown can't name a place when it asks for the window, so it leaves one
// in the storage both pages share, where the window picks it up.
const KEY = "scrubjay:route";

export function openInWindow(route: Route) {
	localStorage.setItem(KEY, JSON.stringify(route));
	window.scrubjay
		.call("app.openWindow", {})
		.catch(() => localStorage.removeItem(KEY));
}

export function takeRoute(): Route | null {
	const left = localStorage.getItem(KEY);
	localStorage.removeItem(KEY);
	try {
		return left ? (JSON.parse(left) as Route) : null;
	} catch {
		return null;
	}
}

/** Calls `go` for every place the dropdown or the menu asks the window to show. */
export function onRouteAsked(go: (route: Route) => void) {
	const take = () => {
		const route = takeRoute();
		if (route) go(route);
	};
	// The menu names its place in the address. Cleared, so asking again is heard.
	const fromMenu = () => {
		if (window.location.hash !== "#settings") return;
		window.history.replaceState(null, "", "#window");
		go({ view: "settings" });
	};
	take();
	fromMenu();
	window.addEventListener("storage", take);
	window.addEventListener("hashchange", fromMenu);
	return () => {
		window.removeEventListener("storage", take);
		window.removeEventListener("hashchange", fromMenu);
	};
}
