/** The reader as a real utility process. */
import { join } from "node:path";
import { app, utilityProcess } from "electron";
import type { Child } from "./reader.ts";

export function spawnReader(): Child {
	const child = utilityProcess.fork(
		join(import.meta.dirname, "reader.js"),
		[],
		// Nothing it prints could be trusted not to hold content.
		{ serviceName: "Scrubjay reader", stdio: "ignore" },
	);
	return {
		send: (job) => child.postMessage(job),
		listen(message, exit) {
			child.on("message", message);
			child.on("exit", exit);
		},
		kill() {
			// SIGKILL: a parser in a long loop would not answer anything gentler.
			if (child.pid) process.kill(child.pid, "SIGKILL");
			else child.kill();
		},
		memory() {
			const metric = app.getAppMetrics().find((m) => m.pid === child.pid);
			return (metric?.memory.workingSetSize ?? 0) * 1024;
		},
	};
}
