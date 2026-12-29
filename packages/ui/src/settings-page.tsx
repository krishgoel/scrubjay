import { useCallback, useEffect, useRef } from "react";
import type { ConnectRequest } from "./approval.tsx";
import type { Client } from "./client.ts";
import { ConnectedAI } from "./connected.tsx";
import type { useImport } from "./import.tsx";
import { Settings } from "./settings.tsx";
import { Sources } from "./sources.tsx";

/** Everything that is set up, on one page: sources, connected AIs, the rest. */
export function SettingsPage({
	client,
	now,
	importing,
	to,
	onReview,
}: {
	client: Client;
	now: Date;
	importing: ReturnType<typeof useImport>;
	/** The route that brought them here; `connected` starts at the AIs. */
	to: { view: string };
	onReview: (request: ConnectRequest) => void;
}) {
	const ais = useRef<HTMLElement>(null);
	const toAis = useCallback(() => {
		if (to.view === "connected") ais.current?.scrollIntoView();
	}, [to]);
	// Asked for again while here, and again once the rows above have arrived.
	useEffect(toAis, [toAis]);
	return (
		// Rows stand on the page itself, not in cards.
		<div className="plain">
			<Sources
				client={client}
				now={now}
				importing={importing}
				onSettled={toAis}
			/>
			<section ref={ais} aria-labelledby="connected-ais">
				<h2 id="connected-ais" className="label px-0!">
					Connected AIs
				</h2>
				<ConnectedAI client={client} now={now} onReview={onReview} />
			</section>
			<section aria-labelledby="general">
				<h2 id="general" className="label px-0!">
					General
				</h2>
				<Settings client={client} />
			</section>
		</div>
	);
}
