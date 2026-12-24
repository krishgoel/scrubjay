import { StrictMode, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { Account } from "./account.tsx";
import "./styles.css";

function onHashChange(changed: () => void) {
	window.addEventListener("hashchange", changed);
	return () => window.removeEventListener("hashchange", changed);
}

// Stands in for the screens in packages/ui. The hash says which one main wants.
function App() {
	const view = useSyncExternalStore(onHashChange, () =>
		window.location.hash.slice(1),
	);
	return (
		// The top of the page drags the window, which has no title bar.
		<main className="px-6 pt-14 pb-6 font-sans [-webkit-app-region:drag]">
			<h1 className="text-2xl font-semibold">Scrubjay</h1>
			<p className="mt-1 opacity-70">The {view} screen isn't built yet.</p>
			{view !== "window" && (
				<button
					type="button"
					className="mt-4 [-webkit-app-region:no-drag] rounded-md bg-blue-600 px-3 py-1.5 text-white"
					onClick={() => window.scrubjay.call("app.openWindow", {})}
				>
					Open Scrubjay
				</button>
			)}
			<Account />
		</main>
	);
}

const root = document.getElementById("root");
if (root)
	createRoot(root).render(
		<StrictMode>
			<App />
		</StrictMode>,
	);
