import { expect, test } from "bun:test";
import { approvalLink } from "./public/link.js";

const id = "abcdefghijklmnopqrstuvwxyz234567";

test("a well formed request opens the app with that id and nothing else", () => {
	expect(approvalLink(`?authorization_id=${id}`)).toBe(
		`scrubjay://oauth/approve?authorization_id=${id}`,
	);
});

test.each([
	"",
	"?",
	"?authorization_id=",
	"?authorization_id=javascript:alert(1)",
	`?authorization_id=javascript:${id}`,
	`?authorization_id=${id.slice(1)}`,
	`?authorization_id=${id}a`,
	`?authorization_id=${id.toUpperCase()}`,
	`?authorization_id=${id.slice(1)}-`,
	`?authorization_id=${id.slice(3)}%41`,
	`?authorization_id=${id}%26x%3D1`,
	`?authorization_id=${id}\n`,
	`?authorization_id=${id}&redirect_uri=https://other.example`,
	`?next=scrubjay://x&authorization_id=${id}`,
	`?authorization_id=${id}&authorization_id=${id}`,
	`?authorization_id=${id}&`,
	`?Authorization_id=${id}`,
	`?next=1?authorization_id=${id}`,
])("refuses %j", (search) => {
	expect(approvalLink(search)).toBeNull();
});
