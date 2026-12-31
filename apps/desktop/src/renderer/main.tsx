import { AppWindow, type Route, SignIn } from "@scrubjay/ui";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import appIcon from "../../resources/icon.png";
import { onRouteAsked } from "./route.ts";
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

function Window() {
	const [route, setRoute] = useState<Route>({ view: "today" });
	useEffect(() => onRouteAsked(setRoute), []);
	return <AppWindow client={client} route={route} onRoute={setRoute} />;
}

function App() {
	const signedIn = useSignedIn();
	if (signedIn === undefined) return null;
	if (signedIn === false) return <SignIn client={client} icon={appIcon} />;
	return <Window />;
}

const root = document.getElementById("root");
if (root)
	createRoot(root).render(
		<StrictMode>
			<App />
		</StrictMode>,
	);
