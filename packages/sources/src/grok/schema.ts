import { z } from "zod";

// Only what the parser needs; zod drops the rest, reasoning included.
const text = z.string().nullish();

export const conversation = z.object({
	conversation: z.object({
		id: z.string().min(1),
		title: text,
		create_time: z.unknown().optional(),
		modify_time: z.unknown().optional(),
	}),
	// Messages are checked one by one, so a bad one does not lose the chat.
	responses: z.array(z.object({ response: z.unknown().optional() })),
});

export const response = z.object({
	_id: z.union([z.string().min(1), z.object({ $oid: z.string().min(1) })]),
	sender: z.string(),
	message: text,
	create_time: z.unknown().optional(),
	file_attachments: z.array(z.unknown()).nullish(),
});
