import { z } from "zod";

// Only what the parser needs; zod drops the rest. A field of the wrong type
// reads as absent, so that it never costs the chat or the message.
const text = z.string().optional().catch(undefined);
const any = z.unknown().optional();

export const conversation = z.object({
	conversation: z.object({
		id: any,
		title: text,
		create_time: any,
		modify_time: any,
	}),
	// Entries are checked one by one, so a bad one is the only loss.
	responses: z.array(z.unknown()),
});

export const entry = z.object({
	response: z.object({
		/** A string, or MongoDB's `{ $oid }`. */
		_id: any,
		sender: z.string(),
		// Not dropped when odd: words in a shape we do not read must be reported.
		message: z.string().nullish(),
		create_time: any,
		/** These are only counted. */
		thinking_trace: any,
		agent_thinking_traces: any,
		steps: any,
		web_search_results: any,
		/** Images Grok made. Kept as it is, like the attachments. */
		generated_image_urls: z.unknown().optional(),
		// Kept as it is, so that an odd shape is counted.
		file_attachments: z.unknown().optional(),
	}),
});

export type Response = z.infer<typeof entry>["response"];
