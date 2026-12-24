// A reader that misbehaves in the way its argument says.
const mode = process.argv[2];

process.on("message", (job: { id: number }) => {
	if (mode === "exit") process.exit(1);
	if (mode === "lie")
		process.send?.({ id: job.id, event: { type: "record", record: {} } });
	if (mode === "hang") for (;;);
	if (mode === "grow") {
		// Bounded, so that a broken watch cannot exhaust the machine.
		const held: Buffer[] = [];
		const more = setInterval(() => {
			held.push(Buffer.alloc(20_000_000, 1));
			if (held.length === 30) clearInterval(more);
		}, 20);
	}
});
