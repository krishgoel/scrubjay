import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { UserError } from "../bridge.ts";

const cancelledError = () => new UserError("Sign-in was cancelled.");

/** For after every wait in a sign-in: a cancelled one goes no further. */
export function stillWanted(signal: AbortSignal) {
	if (signal.aborted) throw cancelledError();
}

/** Listens on a free loopback port for the one callback carrying `state`. */
export async function listen(
	state: string,
	issuer: string,
	wanted: AbortSignal,
	limit = 600_000,
	providerName = "OpenAI",
) {
	// A tab left open must not keep the port open.
	const signal = AbortSignal.any([wanted, AbortSignal.timeout(limit)]);
	let settle: (result: URLSearchParams | Error) => void = () => {};
	const callback = new Promise<URLSearchParams>((resolve, reject) => {
		settle = (result) =>
			result instanceof Error ? reject(result) : resolve(result);
	});
	// Nobody may be waiting yet when a cancel arrives.
	callback.catch(() => {});

	let host = "";
	const server = createServer((request, response) => {
		// Null for a request target that isn't a URL; throwing here would reach main.
		const url = URL.parse(request.url ?? "/", `http://${host}`);
		const reply = (status: number, text: string) =>
			response
				.writeHead(status, {
					"content-type": "text/plain; charset=utf-8",
					connection: "close",
				})
				.end(text);
		// The Host check stops a web page that resolves its own name to us.
		if (
			request.method !== "GET" ||
			request.headers.host !== host ||
			url?.pathname !== "/auth/callback"
		)
			reply(404, "Not found");
		else if (url.searchParams.get("state") !== state)
			reply(400, "This isn't the sign-in Scrubjay is waiting for.");
		else answer(url.searchParams, reply);
	});

	function answer(
		params: URLSearchParams,
		reply: (status: number, text: string) => void,
	) {
		reply(200, "You can close this tab and go back to Scrubjay.");
		// One callback with the right state is all it takes.
		server.close();
		const from = params.get("iss");
		if (from && from !== issuer)
			settle(new UserError("That sign-in came from somewhere else."));
		else if (params.has("error"))
			settle(
				new UserError(
					params.get("error") === "access_denied"
						? "You didn't allow access, so nothing changed."
						: `${providerName} couldn't sign you in. Try again.`,
				),
			);
		else settle(params);
	}
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
	const cancelled = () => settle(cancelledError());
	signal.addEventListener("abort", cancelled);
	return {
		redirectUri: `http://${host}/auth/callback`,
		callback,
		close() {
			signal.removeEventListener("abort", cancelled);
			server.close();
		},
	};
}
