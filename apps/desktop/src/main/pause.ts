import {
	type DesktopCall,
	type DesktopOutput,
	sourceKind,
} from "@scrubjay/core";
import type { Reply } from "./bridge.ts";

type Call = (name: DesktopCall, input: unknown) => Promise<Reply>;

/** Whether every source is paused, or null if nothing can say. */
export async function allPaused(call: Call): Promise<boolean | null> {
	const reply = await call("sources.list", {});
	if (!reply.ok) return null;
	const { sources } = reply.value as DesktopOutput<"sources.list">;
	return sources.length > 0 && sources.every((source) => source.paused);
}

/** Pauses or resumes every source, and says what the tick should now show. */
export async function setPaused(call: Call, paused: boolean) {
	let error: string | null = null;
	for (const kind of sourceKind.options) {
		const reply = await call("sources.pause", { kind, paused });
		if (reply.ok) continue;
		error = reply.error;
		break;
	}
	// Without a list, a failure halfway means not everything is paused.
	const checked = (await allPaused(call)) ?? (error ? false : paused);
	return { checked, error };
}
