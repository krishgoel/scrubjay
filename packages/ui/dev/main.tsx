// A page to look at the screens:
// index.html?view=window|dropdown|signin&state=empty|loading|error&rows=13000&backdrop=light|dark
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { AppWindow, Dropdown, type Route, SignIn } from "../src/index.ts";
import { type SampleState, sampleClient } from "./sample-client.ts";

/** The sample data's "today". */
const now = new Date("2026-03-06T09:32:00Z");

const params = new URLSearchParams(location.search);
document.documentElement.dataset.backdrop = params.get("backdrop") ?? "";
const client = sampleClient(
	(params.get("state") as SampleState | null) ?? "ready",
	Number(params.get("rows")),
);

function Page() {
	const [route, setRoute] = useState<Route>({ view: "today" });
	if (params.get("view") === "signin") return <SignIn client={client} />;
	if (params.get("view") !== "window")
		return (
			<div className="popover">
				<Dropdown
					client={client}
					now={now}
					onOpen={(route) => console.log("open", route)}
				/>
			</div>
		);
	return (
		<AppWindow client={client} now={now} route={route} onRoute={setRoute} />
	);
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Page />);
