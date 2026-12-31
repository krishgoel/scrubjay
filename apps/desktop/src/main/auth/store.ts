import { randomUUID } from "node:crypto";
import {
	closeSync,
	fsyncSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { UserError } from "../bridge.ts";

/**
 * Electron's safeStorage, which keeps its key in the macOS keychain. Electron
 * plans to remove these synchronous calls, and this design relies on them: see
 * `createStore`.
 */
export type Cipher = {
	isEncryptionAvailable: () => boolean;
	encryptString: (text: string) => Buffer;
	decryptString: (data: Buffer) => string;
};

/** Which app registration this Mac is. No secrets, and it survives sign-out. */
const registration = z.object({
	hostId: z.string().optional(),
	clientId: z.string().optional(),
	subject: z.string().optional(),
});
export type Registration = z.infer<typeof registration>;

const tokens = z.object({
	accessToken: z.string(),
	refreshToken: z.string(),
	expiresAt: z.number(),
});
export type Tokens = z.infer<typeof tokens>;

/** One sign-in. It is never an ID token or a nonce. */
const credentials = z.object({
	clientId: z.string(),
	email: z.string(),
	openai: tokens.nullable(),
	server: tokens,
	provider: z.literal("google").optional(),
	ownerId: z.uuid().optional(),
	/** The address of the project `server` came from, and may go back to. */
	project: z.string().optional(),
});
const secrets = credentials.refine(({ openai, provider, ownerId }) =>
	provider === "google" ? openai === null && !!ownerId : openai !== null,
);
export type Secrets = z.infer<typeof secrets>;

/** Tokens given up and still to be revoked. Either half may be missing. */
const parked = credentials.extend({
	openai: tokens.nullable(),
	server: tokens.nullable(),
});
export type Parked = z.infer<typeof parked>;

/** Replaces `path` in one step, readable by the owner only. */
export function writePrivate(path: string, data: string | Buffer) {
	mkdirSync(dirname(path), { recursive: true });
	const temporary = `${path}.tmp`;
	rmSync(temporary, { force: true });
	const file = openSync(temporary, "wx", 0o600);
	try {
		writeFileSync(file, data);
		fsyncSync(file);
	} finally {
		closeSync(file);
	}
	renameSync(temporary, path);
}

/**
 * The account's files. Everything is synchronous, so no write is ever under way
 * while a sign-out moves the secrets aside.
 */
export function createStore(folder: string, cipher: Cipher) {
	const account = join(folder, "account");
	/** A new name for each, so none replaces another. */
	const aside = () => join(folder, `account.revoking-${randomUUID()}`);
	const registered = join(folder, "registration.json");

	const bytes = (path: string) => {
		try {
			return readFileSync(path);
		} catch {
			return null;
		}
	};
	/** Null for a file that is damaged, or that the keychain won't open. */
	const open = (data: Buffer) => {
		try {
			return parked.parse(JSON.parse(cipher.decryptString(data)));
		} catch {
			return null;
		}
	};
	const forget = (path: string) => {
		try {
			rmSync(path, { force: true });
		} catch {
			// It stays, and the next start tries again.
		}
	};
	const files = () => {
		try {
			return readdirSync(folder).map((name) => join(folder, name));
		} catch {
			return [];
		}
	};
	// A write that a quit cut short may hold tokens nothing will ever read.
	for (const path of files()) if (path.endsWith(".tmp")) forget(path);

	return {
		/** Throws if nothing could be saved safely. */
		check() {
			if (!cipher.isEncryptionAvailable())
				throw new UserError(
					"Scrubjay can't encrypt on this Mac, so it won't sign in.",
				);
		},
		registration(): Registration {
			try {
				return registration.parse(
					JSON.parse(bytes(registered)?.toString() ?? "{}"),
				);
			} catch {
				return {};
			}
		},
		register(next: Registration) {
			writePrivate(registered, JSON.stringify(next));
		},
		/**
		 * The saved sign-in, or null. One that can't be read stays where it is, as
		 * the keychain may only be locked, until a new sign-in replaces it.
		 */
		load(): Secrets | null {
			const data = bytes(account);
			// Half a sign-in is only ever something to revoke.
			return secrets.safeParse(data && open(data)).data ?? null;
		},
		save(next: Secrets) {
			this.check();
			writePrivate(account, cipher.encryptString(JSON.stringify(next)));
		},
		/** Writes down what is about to be revoked. Returns how to forget it. */
		park(next: Parked) {
			this.check();
			const path = aside();
			writePrivate(path, cipher.encryptString(JSON.stringify(next)));
			return () => forget(path);
		},
		/**
		 * Takes the sign-in out of use, keeping it for revoking. A rename needs no
		 * encryption and almost no disk space. A file that can't be moved or
		 * deleted is emptied. `removed` is false if the secrets are still there;
		 * `discard` is null if nothing was kept.
		 */
		retire(): { removed: boolean; discard: (() => void) | null } {
			const path = aside();
			try {
				renameSync(account, path);
				return { removed: true, discard: () => forget(path) };
			} catch {
				try {
					rmSync(account, { force: true });
				} catch {
					try {
						truncateSync(account);
					} catch {
						return { removed: false, discard: null };
					}
				}
			}
			return { removed: true, discard: null };
		},
		/** Sign-outs that still have to be finished. */
		leftovers() {
			return files()
				.filter((path) => path.startsWith(`${account}.revoking-`))
				.map((path) => {
					const data = bytes(path);
					return {
						/** Null if it can't be read now. */
						secrets: data && open(data),
						discard: () => forget(path),
					};
				});
		},
	};
}
export type Store = ReturnType<typeof createStore>;
