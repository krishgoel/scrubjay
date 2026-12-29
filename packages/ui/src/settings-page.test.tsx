// The routes that had pages of their own, as a menu or a link still asks for them.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AppWindow } from "./app-window.tsx";
import type { Client } from "./client.ts";

const client: Client = {
	call: () => new Promise(() => {}),
	on: () => () => {},
};

test.each(["settings", "sources", "connected"] as const)(
	"%s lands on the one Settings page",
	(view) => {
		globalThis.localStorage ??= { getItem: () => null } as unknown as Storage;
		const html = renderToStaticMarkup(
			<AppWindow client={client} route={{ view }} onRoute={() => {}} />,
		);
		expect(html).toMatch(/<h1[^>]*>Settings<\/h1>/);
		for (const part of ["Loading", "Connected AIs", "General"])
			expect(html).toContain(part);
	},
);
