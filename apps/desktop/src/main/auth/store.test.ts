import { expect, test } from "bun:test";
import {
	chmod,
	mkdtemp,
	readdir,
	readFile,
	stat,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Cipher, createStore, type Secrets } from "./store.ts";

/** Not real encryption; enough to see what is written in the clear. */
const cipher: Cipher = {
	isEncryptionAvailable: () => true,
	encryptString: (text) => Buffer.from(Buffer.from(text).map((b) => b ^ 0x5a)),
	decryptString: (data) => Buffer.from(data.map((b) => b ^ 0x5a)).toString(),
};
const unavailable: Cipher = {
	isEncryptionAvailable: () => false,
	encryptString: () => {
		throw new Error("no keychain");
	},
	decryptString: () => {
		throw new Error("no keychain");
	},
};
const tokens = {
	accessToken: "access-1",
	refreshToken: "refresh-1",
	expiresAt: 1,
};
const signedIn: Secrets = {
	clientId: "oaiapp_test0001",
	email: "owner@example.com",
	openai: tokens,
	server: tokens,
};
const folder = () => mkdtemp(join(tmpdir(), "scrubjay-store-"));

test("secrets are encrypted and owner-only, the registration holds none", async () => {
	const at = await folder();
	const store = createStore(at, cipher);
	store.register({ hostId: "urn:uuid:x", clientId: "oaiapp_test0001" });
	store.save(signedIn);
	expect(store.load()).toEqual(signedIn);
	expect(store.registration().clientId).toBe("oaiapp_test0001");
	for (const name of ["account", "registration.json"])
		expect((await stat(join(at, name))).mode & 0o777).toBe(0o600);
	const raw = await readFile(join(at, "account"), "latin1");
	for (const secret of ["access-", "refresh-", "owner@example.com"])
		expect(raw).not.toContain(secret);
});

test("nothing is saved when the Mac can't encrypt", async () => {
	const at = await folder();
	const store = createStore(at, unavailable);
	expect(() => store.save(signedIn)).toThrow("can't encrypt");
	expect(await readdir(at)).toEqual([]);
});

test("a damaged file means signing in again, never a dead end", async () => {
	const at = await folder();
	await writeFile(join(at, "account"), "damaged");
	await writeFile(join(at, "registration.json"), "{damaged");
	const store = createStore(at, cipher);
	expect(store.load()).toBeNull();
	expect(store.registration()).toEqual({});
	// Reading leaves it for a keychain that may open next time.
	expect(await readFile(join(at, "account"), "utf8")).toBe("damaged");
	store.save(signedIn);
	expect(store.load()).toEqual(signedIn);
});

/** The files of sign-outs still to be finished. */
const parked = async (at: string) =>
	(await readdir(at)).filter((name) => name.startsWith("account.revoking-"));

test("retiring needs no encryption and keeps the registration", async () => {
	const at = await folder();
	createStore(at, cipher).save(signedIn);
	createStore(at, cipher).register({ clientId: "oaiapp_test0001" });
	const locked = createStore(at, unavailable);
	expect(locked.retire().removed).toBe(true);
	expect(await parked(at)).toHaveLength(1);
	const store = createStore(at, cipher);
	expect(store.load()).toBeNull();
	const [left] = store.leftovers();
	expect(left?.secrets).toEqual(signedIn);
	left?.discard();
	expect(store.leftovers()).toEqual([]);
	expect(store.registration().clientId).toBe("oaiapp_test0001");
});

test("every sign-out keeps its own file", async () => {
	const store = createStore(await folder(), cipher);
	store.save(signedIn);
	const first = store.retire();
	store.save({ ...signedIn, email: "later@example.com" });
	store.retire();
	expect(store.leftovers()).toHaveLength(2);
	first.discard?.();
	expect(store.leftovers()[0]?.secrets?.email).toBe("later@example.com");
});

test("what was given up is kept for revoking, and is never a sign-in", async () => {
	const at = await folder();
	const store = createStore(at, cipher);
	const half = { ...signedIn, server: null };
	const discard = store.park(half);
	expect(store.load()).toBeNull();
	expect(store.leftovers()[0]?.secrets).toEqual(half);
	// Not even under the sign-in's own name.
	const [name = ""] = await parked(at);
	await writeFile(join(at, "account"), await readFile(join(at, name)));
	expect(store.load()).toBeNull();
	discard();
	expect(await parked(at)).toEqual([]);
});

test("retiring without a file says there is nothing to finish", async () => {
	const store = createStore(await folder(), cipher);
	expect(store.retire()).toEqual({ removed: true, discard: null });
});

test("a write that never finished is deleted at the next start", async () => {
	const at = await folder();
	for (const name of ["account.tmp", "account.revoking-x.tmp"])
		await writeFile(join(at, name), "half");
	createStore(at, cipher);
	expect(await readdir(at)).toEqual([]);
});

test("secrets that can't be moved or removed are emptied", async () => {
	const at = await folder();
	const store = createStore(at, cipher);
	store.save(signedIn);
	await chmod(at, 0o500);
	try {
		expect(store.retire().removed).toBe(true);
		expect(store.load()).toBeNull();
		expect(await readFile(join(at, "account"), "utf8")).toBe("");
	} finally {
		await chmod(at, 0o700);
	}
});

test("retiring says when nothing could be done", async () => {
	const at = await folder();
	const store = createStore(at, cipher);
	store.save(signedIn);
	await chmod(join(at, "account"), 0o400);
	await chmod(at, 0o500);
	try {
		expect(store.retire().removed).toBe(false);
	} finally {
		await chmod(at, 0o700);
	}
});

test("a leftover that can't be deleted stays for later", async () => {
	const at = await folder();
	const store = createStore(at, cipher);
	store.save(signedIn);
	store.retire();
	await chmod(at, 0o500);
	try {
		expect(() => store.leftovers()[0]?.discard()).not.toThrow();
		expect(store.leftovers()[0]?.secrets).toEqual(signedIn);
	} finally {
		await chmod(at, 0o700);
	}
});
