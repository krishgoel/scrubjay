// The project the owner types in decides where their sign-in and library go.
import { expect, spyOn, test } from "bun:test";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBridge } from "../bridge.ts";
import { createProject } from "./project.ts";
import type { Config } from "./supabase.ts";

const url = "https://invented.supabase.co";
const key = "sb_publishable_test";
const jwt = `eyJhbGciOiJIUzI1NiJ9.${btoa('{"role":"service_role"}')}.sig`;

async function app(built: Config | null = null, folder?: string) {
	const dir = folder ?? (await mkdtemp(join(tmpdir(), "scrubjay-project-")));
	const project = createProject(dir, built);
	let signedIn = false;
	let cancelled = 0;
	let retried = 0;
	const bridge = createBridge({
		handlers: project.handlers({
			state: () => ({ signedIn }),
			cancel: () => void cancelled++,
			retry: () => void retried++,
		}),
		describe: project.describe(() => signedIn),
		confirm: async (question) => {
			asked.push(question.detail);
			return answer.yes;
		},
	});
	const asked: string[] = [];
	const answer = { yes: true };
	const ask = (name: "server.save" | "server.forget", pressed = true) =>
		bridge(
			{
				url: "app://scrubjay/",
				isMainFrame: true,
				spendInput: () => pressed,
			},
			name,
			name === "server.save" ? { url, key } : {},
		);
	const save = (to: string, secret: string) =>
		bridge(
			{ url: "app://scrubjay/", isMainFrame: true, spendInput: () => true },
			"server.save",
			{ url: to, key: secret },
		);
	const state = async () => {
		const reply = await bridge(
			{ url: "app://scrubjay/", isMainFrame: true },
			"server.state",
			{},
		);
		return reply.ok ? reply.value : reply.error;
	};
	return {
		dir,
		project,
		ask,
		save,
		state,
		asked,
		answer,
		cancelled: () => cancelled,
		retried: () => retried,
		signIn: () => {
			signedIn = true;
		},
	};
}

test("a project is set only by a real press, and not while signed in", async () => {
	const { project, ask, signIn } = await app();
	expect((await ask("server.save", false)).ok).toBe(false);
	expect(project.current()).toBeNull();
	expect((await ask("server.save")).ok).toBe(true);
	expect((await ask("server.forget", false)).ok).toBe(false);
	signIn();
	expect((await ask("server.forget")).ok).toBe(false);
	expect((await ask("server.save")).ok).toBe(false);
	expect(project.current()).toEqual({ url, key });
});

test.each([
	["http://invented.supabase.co", key],
	["https://user:pass@invented.supabase.co", key],
	["ftp://invented.supabase.co", key],
	["http://127.0.0.1.invented.example", key],
	[url, "sb_secret_invented"],
	[url, jwt],
	[url, "sb_publishable_"],
	[url, "Sb_publishable_invented"],
	[url, "sb_publishable_a\r\nx-other: 1"],
])("refused, and nothing kept: %s %s", async (to, secret) => {
	const { project, save } = await app();
	expect((await save(to, secret)).ok).toBe(false);
	expect(project.current()).toBeNull();
});

test("what is kept is private, survives a restart and can be cleared", async () => {
	const first = await app();
	// Pasted with the spaces and path people bring along.
	expect((await first.save(` ${url}/rest/v1 `, ` ${key}\n`)).ok).toBe(true);
	expect(first.cancelled()).toBe(1);
	expect(first.retried()).toBe(1);
	expect((await stat(join(first.dir, "project.json"))).mode & 0o777).toBe(
		0o600,
	);
	const again = await app(null, first.dir);
	expect(again.project.current()).toEqual({ url, key });
	expect(await again.state()).toEqual({
		from: "owner",
		host: "invented.supabase.co",
	});
	await again.ask("server.forget");
	expect(await again.state()).toEqual({ from: null, host: null });
});

test("a damaged or tampered file means asking again", async () => {
	const { dir, project } = await app();
	const file = join(dir, "project.json");
	for (const text of [
		"not json",
		"null",
		JSON.stringify({ url, key: "sb_secret_x" }),
		JSON.stringify({ url: "http://elsewhere.example", key }),
	]) {
		await writeFile(file, text);
		expect(project.current()).toBeNull();
	}
});

test("a build with a project of its own ignores the file", async () => {
	const own = { url: "https://built.example", key };
	const { dir, project, save, state } = await app(own);
	expect((await save(url, key)).ok).toBe(false);
	await writeFile(join(dir, "project.json"), JSON.stringify({ url, key }));
	expect(project.current()).toEqual(own);
	expect(await state()).toEqual({ from: "build", host: "built.example" });
	expect(await readFile(join(dir, "project.json"), "utf8")).toContain(url);
});

test("the address and key are never logged", async () => {
	const logs = [spyOn(console, "error"), spyOn(console, "log")];
	const { save } = await app();
	await save(url, "sb_secret_invented");
	await save(url, key);
	for (const log of logs) {
		expect(JSON.stringify(log.mock.calls)).not.toMatch(/invented/);
		log.mockRestore();
	}
});

test("saving is asked about outside the page, with the host in full", async () => {
	const { project, save, asked, answer, cancelled } = await app();
	answer.yes = false;
	expect((await save("https://inv\u0435nted.supabase.co/x", key)).ok).toBe(
		false,
	);
	expect(asked[0]).toContain(new URL("https://inv\u0435nted.supabase.co").host);
	expect(asked[0]).toContain("xn--");
	expect(project.current()).toBeNull();
	expect(cancelled()).toBe(0);
	// Nothing to ask about what would be refused anyway.
	expect((await save(url, "sb_secret_x")).ok).toBe(false);
	expect(asked.length).toBe(1);
});
