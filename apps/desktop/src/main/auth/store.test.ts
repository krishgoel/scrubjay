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

test("retiring needs no encryption and keeps the registration", async () => {
	const at = await folder();
	createStore(at, cipher).save(signedIn);
	createStore(at, cipher).register({ clientId: "oaiapp_test0001" });
	const locked = createStore(at, unavailable);
	expect(locked.retire()).toBe(true);
	expect((await readdir(at)).sort()).toEqual([
		"account.revoking",
		"registration.json",
	]);
	const store = createStore(at, cipher);
	expect(store.load()).toBeNull();
	expect(store.leftover()?.secrets).toEqual(signedIn);
	store.leftover()?.discard();
	expect(store.leftover()).toBeNull();
	expect(store.registration().clientId).toBe("oaiapp_test0001");
});

test("finishing one sign-out doesn't discard a later one", async () => {
	const store = createStore(await folder(), cipher);
	store.save(signedIn);
	store.retire();
	const earlier = store.leftover();
	store.save({ ...signedIn, email: "later@example.com" });
	store.retire();
	earlier?.discard();
	expect(store.leftover()?.secrets?.email).toBe("later@example.com");
});

test("secrets that can't be moved or removed are emptied", async () => {
	const at = await folder();
	const store = createStore(at, cipher);
	store.save(signedIn);
	await chmod(at, 0o500);
	try {
		expect(store.retire()).toBe(true);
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
		expect(store.retire()).toBe(false);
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
		expect(() => store.leftover()?.discard()).not.toThrow();
		expect(store.leftover()?.secrets).toEqual(signedIn);
	} finally {
		await chmod(at, 0o700);
	}
});
