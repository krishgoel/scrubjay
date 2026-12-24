// A page to look at the screens:
// index.html?view=window|dropdown|signin&state=empty|loading|error&rows=50000&backdrop=light|dark
import type { DesktopOutput } from "@scrubjay/core";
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

// ?broken=empty|error: a record comes back with nothing, or reading it, Ask and saving fail.
const broken = params.get("broken");
const call = client.call;
// ?slow=ms holds back forgetting, and reading and saving settings, to see what can happen meanwhile.
const slow = Number(params.get("slow"));
if (slow)
	client.call = async (name, input) => {
		if (["memories.forget", "settings.get", "settings.save"].includes(name))
			await new Promise((done) => setTimeout(done, slow));
		return call(name, input);
	};
if (broken)
	client.call = async (name, input) => {
		const fails = ["record.get", "ask.start", "memories.save", "notes.save"];
		if (broken === "error" && fails.includes(name)) throw new Error("broken");
		if (name !== "record.get") return call(name, input);
		const found = (await call(name, input)) as DesktopOutput<"record.get">;
		return { ...found, record: { ...found.record, parts: [] } } as never;
	};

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
