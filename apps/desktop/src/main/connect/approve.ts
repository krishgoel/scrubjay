// Approving an AI, and listing the ones let in. Anyone can send a link or name an app, so
// nothing is approved without main's own question, and only an address shown there is opened.
import { randomUUID } from "node:crypto";
import type { DesktopEvent } from "@scrubjay/core";
import { z } from "zod";
import type { createAccount } from "../auth/account.ts";
import { SignedOut } from "../auth/signed-out.ts";
import { type Describers, type Handlers, UserError } from "../bridge.ts";

const LINK =
	/^scrubjay:\/\/oauth\/approve\?authorization_id=([a-z2-7]{32})(?![\s\S])/;
/** As long as Supabase keeps a request. */
const LIFETIME = 10 * 60_000;
const GONE =
	"That request has expired or isn't known. Start connecting again from the AI.";
const LOCAL = ["localhost", "127.0.0.1", "[::1]"];
/** An editor's own scheme opens anything in it, so only its sign-in address. */
const EDITORS = ["cursor://anysphere.cursor-mcp/oauth/callback"];
/** What the auth server adds to the address the app registered. */
const ADDED = ["code", "state", "iss"];

type AuthPath = Parameters<ReturnType<typeof createAccount>["auth"]>[0];

const client = z.object({ id: z.string(), name: z.string().default("") });
const details = z.union([
	z.object({ redirect_url: z.string() }),
	z.object({ redirect_uri: z.string(), client }),
]);
const consented = z.object({ redirect_url: z.string() });
const grants = z.array(z.object({ client, granted_at: z.string().optional() }));
const health = z.object({ version: z.string() });
const refused = z.object({ error_code: z.string() });

/**
 * Before 2.198.0 the Auth server let an approved AI's token change the owner's account
 * and approve other apps.
 */
function guarded(version: string) {
	const [, major, minor, early] =
		/^v?(\d+)\.(\d+)\.\d+(-.+)?$/.exec(version) ?? [];
	const at = Number(major) * 1000 + Number(minor);
	return at > 2198 || (at === 2198 && !early);
}

/** An address worth asking about: the web, this Mac, or a known editor. */
function address(text: string) {
	const url = URL.parse(text);
	if (!url || url.username || url.password || url.hash || url.href.length > 500)
		return null;
	const local = url.protocol === "http:" && LOCAL.includes(url.hostname);
	return url.protocol === "https:" || local || EDITORS.includes(url.href)
		? url
		: null;
}

/** Whether `returned` is `shown` with only the auth server's answer added. */
function leadsTo(shown: URL, returned: string) {
	const url = URL.parse(returned);
	if (!url || url.hash) return false;
	const where = ({ protocol, username, password, host, pathname }: URL) =>
		JSON.stringify([protocol, username, password, host, pathname]);
	if (where(url) !== where(shown)) return false;
	const extra = [...url.searchParams].map((pair) => JSON.stringify(pair));
	for (const pair of shown.searchParams) {
		const at = extra.indexOf(JSON.stringify(pair));
		if (at < 0) return false;
		extra.splice(at, 1);
	}
	return extra.every((pair) => ADDED.includes(JSON.parse(pair)[0]));
}

/** A name on one line, with nothing hidden in it and no room to say much. */
function named(name: string) {
	// Quotes would let it end its own and carry on as Scrubjay. U+2800 is a blank.
	const clean = [
		...name
			.replace(
				/[\p{Quotation_Mark}\u02ba\u02dd\u02ee\u05f4\u2032-\u2037\u3003]/gu,
				"",
			)
			.replace(
				/[\s\p{Cc}\p{Cf}\p{M}\p{Default_Ignorable_Code_Point}\u2800]+/gu,
				" ",
			)
			.trim(),
	];
	if (clean.length > 60) return `${clean.slice(0, 60).join("")}…`;
	return clean.join("") || "Unnamed app";
}

type Pending = {
	request: DesktopEvent<"connect.requested">;
	authorizationId: string;
	to: URL;
	/** Set when the person had let this app in before: there is nothing to consent to. */
	answer?: string;
	since: number;
	/** The sign-in that fetched it. It ends with that sign-in. */
	session: object;
	/** An answer is on its way. */
	busy?: boolean;
};

export function createApproval(options: {
	serverUrl: string | null;
	account: {
		session(): object | null;
		/** Asks the auth server, as the signed-in person. */
		auth(path: AuthPath, init?: RequestInit): Promise<Response>;
	};
	openBrowser: (url: string) => Promise<void>;
	show: (request: Pending["request"]) => void;
	changed: () => void;
	/** For what a link has no window to say in. */
	tell: (message: string) => void;
	now?: () => number;
}) {
	const { account, now = Date.now } = options;
	/** One request at a time. */
	let pending: Pending | null = null;
	/** The id being fetched. */
	let fetching: string | null = null;
	/** Ids already fetched, so none is offered twice. */
	const seen = new Set<string>();
	const current = () => {
		if (
			pending &&
			(pending.session !== account.session() ||
				now() - pending.since >= LIFETIME)
		)
			pending = null;
		return pending;
	};

	/**
	 * Answers the request shown. A try that didn't get through leaves it there to
	 * be answered again.
	 */
	async function decide(
		requestId: string,
		answer: (found: Pending) => Promise<void>,
	) {
		const found = current();
		if (found?.request.requestId !== requestId || found.busy)
			throw new UserError(GONE);
		found.busy = true;
		try {
			await answer(found);
			if (pending === found) pending = null;
		} catch (error) {
			found.busy = false;
			if ((error as Error).message === GONE && pending === found)
				pending = null;
			throw error;
		} finally {
			options.changed();
		}
	}

	/** The answer to an auth call, or the reason there is none. */
	async function ask<T>(
		schema: z.ZodType<T>,
		path: AuthPath,
		init?: RequestInit,
	) {
		const response = await account.auth(path, init);
		if ([400, 404].includes(response.status)) throw new UserError(GONE);
		const body = schema.safeParse(await response.json().catch(() => null));
		if (!response.ok || !body.success)
			throw new UserError("Couldn't reach your server. Try again.");
		return body.data;
	}

	async function checkServer() {
		const response = await account.auth("health");
		const body = health.safeParse(await response.json().catch(() => null));
		if (response.ok && body.success && guarded(body.data.version)) return;
		const message =
			"Your server's Auth version must be 2.198.0 or newer before you connect an AI.";
		// The sheet only says that it failed.
		options.tell(message);
		throw new UserError(message);
	}

	const consent = (id: string, action: "approve" | "deny") =>
		ask(consented, `oauth/authorizations/${id}/consent`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ action }),
		});

	async function fetchRequest(authorizationId: string, session: object) {
		const found = await ask(details, `oauth/authorizations/${authorizationId}`);
		seen.add(authorizationId);
		let to: URL | null;
		let name = "An app you let in before";
		let answer: string | undefined;
		if ("redirect_url" in found) {
			answer = found.redirect_url;
			const url = URL.parse(answer);
			for (const key of ADDED) url?.searchParams.delete(key);
			to = url && address(url.href);
		} else {
			to = address(found.redirect_uri);
			name = found.client.name;
		}
		if (!to)
			throw new UserError(
				"That app wants to be sent somewhere Scrubjay won't open, so it wasn't offered.",
			);
		const request = {
			requestId: randomUUID(),
			clientName: name,
			redirectTo: to.href,
		};
		if (session !== account.session()) throw new SignedOut();
		pending = { request, authorizationId, to, since: now(), session };
		if (answer) pending.answer = answer;
		options.show(request);
	}

	/** A link the Mac handed to the app. Any other shape is ignored. */
	async function open(link: string) {
		const id = LINK.exec(link)?.[1];
		if (!id || id === fetching) return;
		const waiting = current();
		// The page's button, pressed again: bring the window back.
		if (waiting?.authorizationId === id) return options.show(waiting.request);
		if (seen.has(id)) return;
		const session = account.session();
		if (!session)
			return options.tell(
				"Sign in to Scrubjay first, then connect the AI again.",
			);
		if (fetching || waiting)
			return options.tell(
				"Scrubjay handles one AI at a time. Answer the open request first. If you didn't start it, deny it.",
			);
		fetching = id;
		try {
			await fetchRequest(id, session);
		} catch (error) {
			// The id is never logged, and neither is what the server said.
			options.tell(
				error instanceof UserError ? error.message : "Something went wrong.",
			);
		} finally {
			fetching = null;
		}
	}

	const handlers: Handlers = {
		"connect.info": async () => {
			if (!options.serverUrl)
				throw new UserError("This build has no server configured.");
			return { serverUrl: options.serverUrl };
		},
		"connect.list": async () => {
			if (!account.session()) {
				return { requests: [], clients: [] };
			}
			const waiting = current();
			const list = await ask(grants, "user/oauth/grants");
			return {
				requests: waiting ? [waiting.request] : [],
				// Nothing records an AI's calls yet, so there are no times to give.
				clients: list.map(({ client, granted_at }) => ({
					clientId: client.id,
					name: client.name,
					connectedAt: granted_at ?? null,
					firstCallAt: null,
					lastCallAt: null,
				})),
			};
		},
		"connect.approve": async ({ requestId }) => {
			await decide(requestId, async (found) => {
				const url =
					found.answer ??
					(await consent(found.authorizationId, "approve")).redirect_url;
				// Signed out, or someone else, while the server was answering.
				if (found.session !== account.session()) throw new SignedOut();
				if (!leadsTo(found.to, url)) {
					pending = null;
					throw new UserError(
						"Your server answered with a different address, so Scrubjay didn't open it. Disconnect the app below.",
					);
				}
				// The server has its yes, so another try only has to open this.
				found.answer = url;
				await options.openBrowser(url);
			});
			return {};
		},
		"connect.deny": async ({ requestId }) => {
			// Its address isn't opened: the person said no to being sent there.
			await decide(requestId, async ({ authorizationId, answer }) => {
				if (!answer) await consent(authorizationId, "deny");
			});
			return {};
		},
		"connect.revoke": async ({ clientId }) => {
			const query = new URLSearchParams({ client_id: clientId });
			const response = await account.auth(`user/oauth/grants?${query}`, {
				method: "DELETE",
			});
			const already =
				response.status === 404 &&
				refused.safeParse(await response.json().catch(() => null)).data
					?.error_code === "oauth_consent_not_found";
			if (!response.ok && !already)
				throw new UserError("Couldn't reach your server. Try again.");
			options.changed();
			return {};
		},
	};

	const describe: Describers = {
		"connect.approve": async ({ requestId }) => {
			if (!account.session()) throw new SignedOut();
			if (current()?.request.requestId !== requestId) throw new UserError(GONE);
			await checkServer();
			// It may have ended while the server was asked.
			const found = current();
			if (found?.request.requestId !== requestId) throw new UserError(GONE);
			return {
				message: found.answer
					? "Let an app you approved before use Scrubjay again?"
					: `Let “${named(found.request.clientName)}” use Scrubjay?`,
				detail: `${found.answer ? "" : "That is the name it gives itself. It is not verified.\n\n"}Approving sends you to:\n${found.to.href}\n\nIt will be able to read and add to your meetings, chats, notes and memories.`,
				action: "Approve",
			};
		},
	};

	return { handlers, describe, open };
}
