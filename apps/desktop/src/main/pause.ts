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
	let kinds: readonly string[] = sourceKind.options;
	// Resuming turns on only what has synced before: a source is turned on by hand.
	const list = paused ? null : await call("sources.list", {});
	// Not knowing which those are is no reason to turn on more.
	if (list && !list.ok) return { checked: true, error: list.error };
	if (list)
		kinds = (list.value as DesktopOutput<"sources.list">).sources
			.filter((source) => source.lastSyncedAt !== null)
			.map((source) => source.kind);
	if (!kinds.length)
		return { checked: true, error: "Turn a source on in the window first." };
	for (const kind of kinds) {
		const reply = await call("sources.pause", { kind, paused });
		if (reply.ok) continue;
		error ??= reply.error;
		// One that can't be paused must not leave the rest running.
		if (!paused) break;
	}
	// Without a list, a failure halfway means not everything is paused.
	const checked = (await allPaused(call)) ?? (error ? false : paused);
	return { checked, error };
}
