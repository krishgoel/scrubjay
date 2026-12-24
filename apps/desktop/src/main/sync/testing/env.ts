// Stands in for the reader, to say what environment it was given. Names only.
process.parentPort.on("message", () => {
	process.parentPort.postMessage(Object.keys(process.env));
});
