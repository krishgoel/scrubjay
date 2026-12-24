// The sample data and its label are for `bun run demo`, never for the app.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const out = join(import.meta.dirname, "..", process.argv[2] ?? "out");
const files = readdirSync(out, { recursive: true, withFileTypes: true }).filter(
	(entry) => entry.isFile(),
);
const found = files.filter((file) =>
	/Tidepool|Sample data|scrubjay-demo/.test(
		readFileSync(join(file.parentPath, file.name), "utf8"),
	),
);
if (!files.length || found.length) {
	console.error(
		files.length
			? `Sample data is in the built app: ${found.map((f) => f.name).join(", ")}`
			: "Nothing was built.",
	);
	process.exit(1);
}
