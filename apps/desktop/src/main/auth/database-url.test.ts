import { expect, test } from "bun:test";
import { databaseUrl } from "./database-url.ts";

const project = "https://project.example.co";

test("a path under /rest/v1/ goes to the project", () => {
	expect(databaseUrl(project, "/rest/v1/rpc/search?q=1").href).toBe(
		`${project}/rest/v1/rpc/search?q=1`,
	);
});

test("nothing else gets the token", () => {
	for (const path of [
		"//other.example/rest/v1/x",
		"\\\\other.example\\rest\\v1\\x",
		"/\\other.example/rest/v1/x",
		"https://other.example/rest/v1/x",
		"http://project.example.co/rest/v1/x",
		"https://project.example.co:8443/rest/v1/x",
		"/rest/v1/../../auth/v1/user",
		"/rest/v1/%2e%2e/%2e%2e/auth/v1/user",
		"/rest/v1/%2E%2E/%2E%2E/auth/v1/user",
		"/rest/v1\\..\\..\\auth/v1/user",
		"/rest/v1/..%2f..%2fauth/v1/user",
		"/rest/v1/..%5c..%5cauth/v1/user",
		"/rest/v1/.\t./.\t./auth/v1/user",
		"/auth/v1/user",
		"/rest/v1",
		"",
	])
		expect(() => databaseUrl(project, path)).toThrow("database path");
});
