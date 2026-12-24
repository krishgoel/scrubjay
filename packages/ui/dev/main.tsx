// A page to look at the screens:
// index.html?state=empty|loading|error&backdrop=light|dark
import { createRoot } from "react-dom/client";
import { Dropdown } from "../src/index.ts";
import { type SampleState, sampleClient } from "./sample-client.ts";

/** The sample data's "today". */
const now = new Date("2026-03-06T09:32:00Z");

const params = new URLSearchParams(location.search);
document.documentElement.dataset.backdrop = params.get("backdrop") ?? "";
const client = sampleClient(
	(params.get("state") as SampleState | null) ?? "ready",
);

const root = document.getElementById("root");
if (root)
	createRoot(root).render(
		<div className="popover">
			<Dropdown
				client={client}
				now={now}
				onOpen={(route) => console.log("open", route)}
			/>
		</div>,
	);
