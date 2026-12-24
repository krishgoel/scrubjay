import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { z } from "zod";
import { UserError } from "../bridge.ts";
import { writePrivate } from "../files.ts";

/** Electron's safeStorage, which keeps its key in the macOS keychain. */
export type Cipher = {
	isEncryptionAvailable: () => boolean;
	encryptString: (text: string) => Buffer;
	decryptString: (data: Buffer) => string;
};

const saved = z.object({
	hostId: z.string().optional(),
	/** Kept after sign-out, so the next sign-in is the same registration. */
	registration: z
		.object({
			clientId: z.string(),
			subject: z.string().optional(),
			email: z.string().optional(),
			/** Sent as a hint on the next sign-in; dropped on sign-out. */
			idToken: z.string().optional(),
		})
		.optional(),
	tokens: z
		.object({
			accessToken: z.string(),
			refreshToken: z.string(),
			expiresAt: z.number(),
		})
		.optional(),
	/** Supabase's session, as its client stores it. */
	supabase: z.record(z.string(), z.string()).default({}),
});
export type Saved = z.infer<typeof saved>;

/** Everything about the account, in one encrypted file. */
export function createStore(file: string, cipher: Cipher) {
	let current: Saved = { supabase: {} };
	let unreadable = false;
	let loaded = false;
	/** Memory is ahead of the file, because a write failed. */
	let ahead = false;
	let queue: Promise<unknown> = Promise.resolve();

	function read(): Saved {
		if (loaded) return current;
		loaded = true;
		try {
			const data = readFileSync(file);
			current = saved.parse(JSON.parse(cipher.decryptString(data)));
		} catch (error) {
			// Never write over a file we couldn't read: it may only be locked.
			unreadable = (error as NodeJS.ErrnoException).code !== "ENOENT";
		}
		return current;
	}

	const store = {
		read,
		/** Throws if nothing can safely be saved. */
		check() {
			read();
			if (!cipher.isEncryptionAvailable())
				throw new UserError(
					"Scrubjay can't encrypt on this Mac, so it won't sign in.",
				);
			if (unreadable)
				throw new UserError(
					"Scrubjay can't read its saved sign-in. Allow keychain access and restart.",
				);
		},
		/**
		 * One change at a time, each written whole. With `always` it holds in
		 * memory even if the write fails: for forgetting, and for rotated tokens.
		 */
		update(change: (saved: Saved) => Saved, always = false) {
			const done = queue.then(async () => {
				store.check();
				const next = change(current);
				if (always) {
					current = next;
					ahead = true;
				}
				await writePrivate(file, cipher.encryptString(JSON.stringify(next)));
				current = next;
				ahead = false;
			});
			queue = done.catch(() => {});
			return done;
		},
		/**
		 * Removes the file, for when what was forgotten can't be written over.
		 * A file that couldn't be read stays: it may only be locked.
		 */
		erase() {
			const done = queue.then(() => {
				if (unreadable) throw new Error("unreadable");
				return rm(file, { force: true });
			});
			queue = done.catch(() => {});
			return done;
		},
		/** Tries again to write what only memory holds. */
		async flush() {
			if (ahead) await store.update((s) => s).catch(() => {});
		},
	};
	return store;
}
