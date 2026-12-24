/** The reader's entry point, run as an Electron utility process. */
import { handle } from "./parse.ts";

process.parentPort.on("message", ({ data }) => {
	void handle(data, (reply) => process.parentPort.postMessage(reply));
});
