import {
	closeSync,
	fsyncSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	rmSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { UserError } from "../bridge.ts";

/** Electron's safeStorage, which keeps its key in the macOS keychain. */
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
const secrets = z.object({
	clientId: z.string(),
	email: z.string(),
	openai: tokens,
	server: tokens,
});
export type Secrets = z.infer<typeof secrets>;

/**
 * The account's files. Everything is synchronous, so no write is ever under way
 * while a sign-out moves the secrets aside.
 */
export function createStore(folder: string, cipher: Cipher) {
	const account = join(folder, "account");
	const revoking = join(folder, "account.revoking");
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
			return secrets.parse(JSON.parse(cipher.decryptString(data)));
		} catch {
			return null;
		}
	};
	/** Replaces `path` in one step, readable by the owner only. */
	function write(path: string, data: string | Buffer) {
		mkdirSync(folder, { recursive: true });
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
			write(registered, JSON.stringify(next));
		},
		/**
		 * The saved sign-in, or null. One that can't be read stays where it is, as
		 * the keychain may only be locked, until a new sign-in replaces it.
		 */
		load(): Secrets | null {
			const data = bytes(account);
			return data && open(data);
		},
		save(next: Secrets) {
			this.check();
			write(account, cipher.encryptString(JSON.stringify(next)));
		},
		/**
		 * Takes the sign-in out of use, keeping it for revoking. A rename needs no
		 * encryption and almost no disk space. A file that can't be moved or
		 * deleted is emptied. False if the secrets are still there.
		 */
		retire() {
			try {
				renameSync(account, revoking);
			} catch {
				try {
					rmSync(account, { force: true });
				} catch {
					try {
						truncateSync(account);
					} catch {
						return false;
					}
				}
			}
			return true;
		},
		/** A sign-out that still has to be finished. */
		leftover() {
			const data = bytes(revoking);
			if (!data) return null;
			return {
				secrets: open(data),
				/** Leaves a later sign-out's file alone. */
				discard() {
					if (!bytes(revoking)?.equals(data)) return;
					try {
						rmSync(revoking, { force: true });
					} catch {
						// It stays, and the next start tries again.
					}
				},
			};
		},
	};
}
export type Store = ReturnType<typeof createStore>;
