// Some failures can only be fixed with what the message says, so it must reach the person.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SignInAction } from "./sign-in.tsx";

const render = (message: string) =>
	renderToStaticMarkup(
		<SignInAction
			state={{ error: message }}
			onSignIn={() => {}}
			onCancel={() => {}}
		/>,
	);

test("a failed sign-in says what the app said, so it can be copied", () => {
	const html = render(
		"Register client id oaiapp_test0001 and subject subject-owner.",
	);
	expect(html).toContain("oaiapp_test0001 and subject subject-owner");
	expect(html).toContain("selectable");
	expect(html).not.toContain("Check your connection");
});

test("the message is shown as text, never as markup", () => {
	expect(render('<img src=x onerror="alert(1)">')).not.toContain("<img");
});
