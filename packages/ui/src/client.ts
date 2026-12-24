import type {
	DesktopCall,
	DesktopEvent,
	DesktopInput,
	DesktopOutput,
	desktopEvents,
} from "@scrubjay/core";
import { useCallback, useEffect, useState } from "react";

/** The only way screens reach data. The app implements it over its process boundary. */
export interface Client {
	call<Name extends DesktopCall>(
		name: Name,
		input: DesktopInput<Name>,
	): Promise<DesktopOutput<Name>>;
	/** Returns a function that stops listening. */
	on<Name extends keyof typeof desktopEvents>(
		name: Name,
		listener: (event: DesktopEvent<Name>) => void,
	): () => void;
}

export interface Loaded<T> {
	/** Absent until the first answer for the current `load`. */
	data: T | undefined;
	failed: boolean;
	retry: () => void;
}

/**
 * Runs `load` now and again whenever data changes, keeping the old answer on screen
 * meanwhile. `load` must be stable (module level or `useCallback`).
 */
export function useLoad<T>(
	client: Client,
	load: (client: Client) => Promise<T>,
): Loaded<T> {
	const [state, setState] = useState<{
		load?: typeof load;
		data?: T | undefined;
		failed: boolean;
	}>({ failed: false });
	const [attempt, setAttempt] = useState(0);
	const retry = useCallback(() => setAttempt((n) => n + 1), []);

	useEffect(() => client.on("data.changed", retry), [client, retry]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` asks for a reload.
	useEffect(() => {
		let stale = false;
		load(client).then(
			(data) => {
				if (!stale) setState({ load, data, failed: false });
			},
			() => {
				if (stale) return;
				setState((old) => ({
					load,
					data: old.load === load ? old.data : undefined,
					failed: true,
				}));
			},
		);
		return () => {
			stale = true;
		};
	}, [client, load, attempt]);

	const current = state.load === load;
	return {
		data: current ? state.data : undefined,
		failed: current && state.failed,
		retry,
	};
}
