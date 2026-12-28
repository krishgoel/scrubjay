import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type Handlers, UserError } from "../bridge.ts";
import { readConfig } from "./account.ts";
import { writePrivate } from "./store.ts";
import type { Config } from "./supabase.ts";

/**
 * The project the app talks to: the build's own, or the one the owner typed in.
 * Neither the address nor the key is a secret, but they decide where a sign-in
 * goes, so only a person changes them, and only while signed out.
 */
export function createProject(folder: string, built: Config | null) {
	const file = join(folder, "project.json");

	/** Null when there is none, or the file is damaged: then it is asked for. */
	function current(): Config | null {
		if (built) return built;
		try {
			const { url, key } = JSON.parse(readFileSync(file, "utf8"));
			return readConfig(url, key);
		} catch {
			return null;
		}
	}

	const handlers = (account: {
		state: () => { signedIn: boolean };
		cancel: () => void;
		retry: () => void;
	}): Handlers => {
		function allowChange() {
			if (built) throw new UserError("This build has its own project.");
			if (account.state().signedIn)
				throw new UserError("Sign out before changing the project.");
			// A sign-in still open in the browser was for the old one.
			account.cancel();
		}
		return {
			"server.state": async () => {
				const config = current();
				return {
					from: built ? "build" : config ? "owner" : null,
					host: config ? new URL(config.url).host : null,
				};
			},
			"server.save": async ({ url, key }) => {
				allowChange();
				const config = readConfig(url.trim(), key.trim());
				if (!config)
					throw new UserError(
						"That isn't a project address and publishable key. The address starts with https and the key with sb_publishable_.",
					);
				try {
					writePrivate(file, JSON.stringify(config));
				} catch {
					throw new UserError("Scrubjay couldn't save that on this Mac.");
				}
				// A sign-out may have been waiting for this project.
				account.retry();
				return {};
			},
			"server.forget": async () => {
				allowChange();
				try {
					rmSync(file, { force: true });
				} catch {
					throw new UserError("Scrubjay couldn't remove that from this Mac.");
				}
				return {};
			},
		};
	};

	return { current, handlers };
}
