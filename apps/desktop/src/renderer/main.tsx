import { AppWindow, Dropdown, type Route, SignIn } from "@scrubjay/ui";
import { StrictMode, useEffect, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { onRouteAsked, openInWindow } from "./route.ts";
import "./styles.css";

const client = window.scrubjay;

/** Undefined until main has answered; null if nothing there can say. */
function useSignedIn() {
	const [signedIn, setSignedIn] = useState<boolean | null>();
	useEffect(() => {
		const stop = client.on("auth.changed", (state) =>
			setSignedIn(state.signedIn),
		);
		client.call("auth.state", {}).then(
			(state) => setSignedIn(state.signedIn),
			// The screens then say for themselves what they couldn't load.
			() => setSignedIn(null),
		);
		return stop;
	}, []);
	return signedIn;
}

/** A menu bar panel starts fresh, with today's date, each time it opens. */
function Panel() {
	const [opened, setOpened] = useState(0);
	useEffect(() => {
		const reopened = () => setOpened((count) => count + 1);
		window.addEventListener("focus", reopened);
		return () => window.removeEventListener("focus", reopened);
	}, []);
	return (
		// The panel is a fixed size, so the footer belongs at its foot.
		<div className="h-screen [&>div]:h-full [&>div]:max-h-none [&>div>div:nth-child(2)]:flex-1">
			<Dropdown key={opened} client={client} onOpen={openInWindow} />
		</div>
	);
}

function Window() {
	const [route, setRoute] = useState<Route>({ view: "today" });
	useEffect(() => onRouteAsked(setRoute), []);
	return <AppWindow client={client} route={route} onRoute={setRoute} />;
}

function onHashChange(changed: () => void) {
	window.addEventListener("hashchange", changed);
	return () => window.removeEventListener("hashchange", changed);
}

/** The address says which of main's two windows this is. */
const inPanel = () => /^#(dropdown|search)$/.test(window.location.hash);

function App() {
	const panel = useSyncExternalStore(onHashChange, inPanel);
	const signedIn = useSignedIn();
	if (signedIn === undefined) return null;
	if (signedIn === false) return <SignIn client={client} />;
	return panel ? <Panel /> : <Window />;
}

const root = document.getElementById("root");
if (root)
	createRoot(root).render(
		<StrictMode>
			<App />
		</StrictMode>,
	);
