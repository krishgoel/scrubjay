// The demo has to say whose a project is as the app would.
import { expect, test } from "bun:test";
import { sampleClient } from "../dev/sample-client.ts";

test("sending back the source's own project doesn't make it the owner's", async () => {
	const client = sampleClient("ready");
	const { records } = await client.call("timeline.list", {});
	const found = records.find((record) => record.project_id);
	if (!found?.project_id) throw new Error("No sample record in a project");
	const { id, title, project_id } = found;
	const read = async () => (await client.call("record.get", { id })).record;
	const save = async (project: typeof project_id | "") =>
		client.call("record.save", {
			id,
			version: (await read()).version,
			title,
			project,
		});
	await save(project_id);
	expect((await read()).project_by_owner).toBe(false);
	await save("");
	expect(await read()).toMatchObject({
		project_by_owner: true,
		project_id: null,
	});
	await save(project_id);
	expect((await read()).project_by_owner).toBe(false);
});

test("a saved meeting note appears in its project's activity", async () => {
	const client = sampleClient("ready");
	const { records } = await client.call("timeline.list", { kind: "meeting" });
	const meeting = records.find((record) => record.project_id);
	if (!meeting?.project_id) throw new Error("No sample meeting in a project");
	const { note } = await client.call("notes.save", {
		kind: "note",
		title: "Meeting notes",
		body: "Follow up with the group.",
		record_id: meeting.id,
	});
	const activity = await client.call("activity.list", {
		project: meeting.project_id,
	});
	expect(activity.entries).toContainEqual(
		expect.objectContaining({ type: "note", id: note.id }),
	);
});
