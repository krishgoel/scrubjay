import type { Question } from "./bridge.ts";

type Show = (options: {
	type: "question";
	message: string;
	detail: string;
	buttons: string[];
	defaultId: number;
	cancelId: number;
}) => Promise<{ response: number }>;

/** A native question. Only its second button says yes. */
export async function ask(show: Show, { message, detail, action }: Question) {
	const { response } = await show({
		type: "question",
		message,
		detail,
		buttons: ["Cancel", action],
		defaultId: 0,
		cancelId: 0,
	});
	return response === 1;
}
