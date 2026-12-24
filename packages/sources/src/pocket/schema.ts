import { z } from "zod";

/** Offsets past a week are nonsense and would overflow a date. */
const offset = z.number().min(0).max(604_800_000);

export const transcript = z.looseObject({
	durationMs: offset.optional().catch(undefined),
	// Read one at a time, so a bad one does not cost the recording.
	segments: z.array(z.unknown()),
});

export const segment = z.looseObject({
	startMs: offset,
	speaker: z.string().catch(""),
	text: z.string(),
});

export const meta = z.looseObject({ name: z.string().optional() });
