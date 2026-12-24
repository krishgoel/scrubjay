/** The reader as a real utility process. */
import { join } from "node:path";
import { app, utilityProcess } from "electron";
import type { Child } from "./reader.ts";

export function spawnReader(
	entry = join(import.meta.dirname, "reader.js"),
): Child {
	const child = utilityProcess.fork(
		entry,
		[],
		// Nothing it prints could be trusted not to hold content.
		{
			serviceName: "Scrubjay reader",
			stdio: "ignore",
			// None of the app's variables. An empty object would mean all of them.
			env: { LANG: "en_US.UTF-8" },
		},
	);
	return {
		send: (job) => child.postMessage(job),
		listen(message, exit) {
			child.on("message", message);
			child.on("exit", exit);
		},
		kill() {
			// SIGKILL: a parser in a long loop would not answer anything gentler.
			const now = () => child.pid && process.kill(child.pid, "SIGKILL");
			// Until it has started there is no process to kill, and it would run on.
			if (!now()) child.once("spawn", now);
		},
		memory() {
			const metric = app.getAppMetrics().find((m) => m.pid === child.pid);
			return (metric?.memory.workingSetSize ?? 0) * 1024;
		},
	};
}
