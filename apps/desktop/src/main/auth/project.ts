import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type Describers, type Handlers, UserError } from "../bridge.ts";
import { readConfig } from "./account.ts";
import { writePrivate } from "./store.ts";
import type { Config } from "./supabase.ts";

/**
 * The project the app talks to: the build's own, or the one the owner typed in.
 * Neither the address nor the key is a secret, but they decide where a sign-in
 * goes, so only a person changes them, and only while signed out.
 */
export function createProject(
	folder: string,
	built: Config | null,
	google = false,
) {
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

	function allowed(signedIn: boolean) {
		if (built) throw new UserError("This build has its own project.");
		if (signedIn) throw new UserError("Sign out before changing the project.");
	}

	function typed({ url, key }: { url: string; key: string }): Config {
		const config = readConfig(url.trim(), key.trim());
		if (!config)
			throw new UserError(
				"That isn't a project address and publishable key. The address starts with https and the key with sb_publishable_.",
			);
		return config;
	}

	/**
	 * Saving is asked about outside the page: a press in a compromised window
	 * must not decide where the next sign-in goes.
	 */
	const describe = (signedIn: () => boolean): Describers => ({
		"server.save": async (input) => {
			allowed(signedIn());
			return {
				message: "Use this project?",
				// The host as it will be asked, so a look-alike letter shows.
				detail: `Scrubjay will sign you in and keep your library at:\n${new URL(typed(input).url).host}`,
				action: "Use this project",
			};
		},
	});

	const handlers = (account: {
		state: () => { signedIn: boolean };
		cancel: () => void;
		retry: () => void;
	}): Handlers => {
		function allowChange() {
			allowed(account.state().signedIn);
			// A sign-in still open in the browser was for the old one.
			account.cancel();
		}
		return {
			"server.state": async () => {
				const config = current();
				return {
					from: built ? "build" : config ? "owner" : null,
					host: config ? new URL(config.url).host : null,
					...(built && google && { google: true }),
				};
			},
			"server.save": async (input) => {
				allowChange();
				const config = typed(input);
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

	return { current, describe, handlers };
}
