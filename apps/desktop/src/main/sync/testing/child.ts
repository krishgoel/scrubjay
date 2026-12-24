// The reader's work in a plain child process, for tests.
import { handle } from "../parse.ts";
import type { Job } from "../protocol.ts";

process.on("message", (job) => {
	void handle(job as Job, (reply) => process.send?.(reply));
});
