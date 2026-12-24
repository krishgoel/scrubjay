// Invented data for building screens and tests. No real people or companies.
import { z } from "zod";
import { run, source } from "./desktop.ts";
import { evidence, memory, memoryVersion } from "./memory.ts";
import { note, noteVersion } from "./notes.ts";
import { project, recordWithParts, sourceKind } from "./records.ts";

const hex = (n: number) => n.toString(16).padStart(12, "0");
const at = (day: number, time = "09:00") => `2026-03-0${day}T${time}:00Z`;

const projects = [
	{ id: `proj_${hex(1)}`, name: "Tidepool", folders: ["~/code/tidepool"] },
	{ id: `proj_${hex(2)}`, name: "Lantern Cafe", folders: [] },
	{ id: `proj_${hex(3)}`, name: "Half marathon", folders: [] },
];
const [tidepool, cafe, running] = projects.map((p) => p.id);

type Turn = [speaker: string, text: string];
let parts = 0;

function conversation(
	n: number,
	source: z.input<typeof sourceKind>,
	title: string,
	day: number,
	projectId: string | undefined,
	turns: Turn[],
) {
	const meeting = ["littlebird", "pocket", "wispr"].includes(source);
	return {
		id: `rec_${hex(n)}`,
		source,
		kind: meeting ? "meeting" : "conversation",
		origin: meeting ? "meeting" : "main",
		title,
		project_id: projectId ?? null,
		url: null,
		participants: meeting ? turns.map(([speaker]) => speaker) : [],
		started_at: at(day),
		ended_at: meeting ? at(day, "09:30") : null,
		parts: turns.map(([speaker, text]) => ({
			part_id: `part_${++parts}`,
			speaker,
			at: at(day),
			text,
		})),
	};
}

const records = [
	conversation(1, "littlebird", "Tidepool planning", 2, tidepool, [
		["Asha", "Let's ship the tide chart before the booking page."],
		["Ben", "Agreed. Booking can wait until April."],
	]),
	conversation(2, "claude_code", "Fix the chart timezone", 2, tidepool, [
		["user", "Always run the tests before you say it is fixed."],
		["assistant", "Ran them: the timezone case passes now."],
	]),
	conversation(3, "chatgpt", "Menu pricing", 3, cafe, [
		["user", "Price the soup so it covers bread too."],
		["assistant", "Then 7.50 keeps your margin."],
	]),
	conversation(4, "claude", "Supplier email", 3, cafe, [
		["user", "Keep it short, I hate long emails."],
		["assistant", "Here is a four-line draft."],
	]),
	conversation(5, "grok", "Training plan", 3, running, [
		["user", "I can only run on Tuesday, Thursday and Sunday."],
		["assistant", "Put the long run on Sunday."],
	]),
	conversation(6, "codex", "Add export button", 4, tidepool, [
		["user", "Export the chart as CSV, not Excel."],
		["assistant", "Added a CSV export."],
	]),
	conversation(7, "pocket", "Walk with a friend", 4, undefined, [
		["Speaker 1", "Your knees will thank you for softer shoes."],
		["Speaker 2", "I will try a pair this week."],
	]),
	conversation(8, "wispr", "Weekly stock check", 4, cafe, [
		["Ravi", "We need oat milk, lemons and two sacks of flour."],
	]),
	conversation(9, "chatgpt", "Kal ka plan", 5, cafe, [
		["user", "Kal subah cafe jaldi kholna hai, staff ko bata do."],
		["assistant", "Theek hai, ek short message bana deta hoon."],
	]),
	{
		...conversation(10, "claude", "Morning routine run", 5, undefined, [
			["assistant", "Processed four records and drafted a daily note."],
		]),
		origin: "routine",
	},
	conversation(11, "littlebird", "Cafe supplier call", 6, cafe, [
		["Asha", "Deliveries move to Monday from next week."],
		["Ravi", "Monday works for us."],
	]),
	conversation(12, "claude_code", "Release checklist", 6, tidepool, [
		["user", "We decided: no releases on Fridays."],
		["assistant", "I added that to the checklist."],
	]),
];

function remembered(
	n: number,
	kind: z.input<typeof memory>["kind"],
	status: z.input<typeof memory>["status"],
	text: string,
	source: { record: number; part: number; quote: string } | null,
) {
	const fields = {
		id: `mem_${hex(n)}`,
		kind,
		statement: text,
		about: null,
		project_id: null,
		applies_when: null,
		basis: source ? "observed" : "stated",
		status,
		valid_from: null,
		version: 1,
		written_by: source ? "routine" : "owner",
	};
	const created = at(6, "18:00");
	const reported = { version: 1, reported_at: created };
	return {
		...fields,
		created_at: created,
		updated_at: created,
		evidence: [
			source
				? {
						...reported,
						record_id: `rec_${hex(source.record)}`,
						part_id: `part_${source.part}`,
						quote: source.quote,
						reported_by: null,
					}
				: {
						...reported,
						record_id: null,
						part_id: null,
						quote: null,
						reported_by: "claude",
					},
		],
		history: [{ ...fields, reason: null, run_id: null, created_at: created }],
	};
}

const memories = [
	remembered(1, "preference", "active", "Prefers short emails.", {
		record: 4,
		part: 7,
		quote: "I hate long emails",
	}),
	remembered(2, "fact", "proposed", "Runs Tuesday, Thursday and Sunday.", {
		record: 5,
		part: 9,
		quote: "I can only run on Tuesday, Thursday and Sunday.",
	}),
	remembered(3, "decision", "replaced", "Deliveries arrive on Friday.", null),
	remembered(4, "instruction", "withdrawn", "Reply in Hinglish.", null),
	remembered(5, "decision", "active", "No releases on Fridays.", {
		record: 12,
		part: 21,
		quote: "no releases on Fridays",
	}),
];

function written(
	n: number,
	kind: z.input<typeof note>["kind"],
	title: string,
	body: string,
	link: { day?: string; record_id?: string; project_id?: string },
) {
	const created = at(6, "18:00");
	const by = { version: 1, written_by: "routine" };
	return {
		id: `note_${hex(n)}`,
		kind,
		title,
		body,
		day: null,
		record_id: null,
		project_id: null,
		...link,
		...by,
		created_at: created,
		updated_at: created,
		history: [{ ...by, title, body, run_id: null, created_at: created }],
	};
}

const notes = [
	written(1, "summary", "Tidepool planning", "Tide chart ships first.", {
		record_id: `rec_${hex(1)}`,
		project_id: `proj_${hex(1)}`,
	}),
	written(2, "daily", "6 March", "Deliveries move to Monday.", {
		day: "2026-03-06",
	}),
	written(3, "note", "Shoe ideas", "Try a softer pair.", {}),
];

const sources = sourceKind.options.map((kind) => ({
	kind,
	paused: kind === "grok",
	lastSyncedAt: at(6),
	lastError: kind === "wispr" ? "Sign in again to keep syncing." : null,
}));

const runs = [
	{
		id: `run_${hex(1)}`,
		actor: "routine",
		status: "done",
		startedAt: at(6, "18:00"),
		finishedAt: at(6, "18:05"),
	},
];

export const sample = z
	.strictObject({
		projects: z.array(project),
		sources: z.array(source),
		runs: z.array(run),
		records: z.array(recordWithParts),
		memories: z.array(
			memory.extend({
				evidence: z.array(evidence),
				history: z.array(memoryVersion),
			}),
		),
		notes: z.array(note.extend({ history: z.array(noteVersion) })),
	})
	.parse({ projects, sources, runs, records, memories, notes });
