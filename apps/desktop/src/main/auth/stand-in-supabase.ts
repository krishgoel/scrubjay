// A local stand-in for the Supabase routes the app uses, for tests.
export function standInSupabase() {
	const fresh = () => ({
		/** What the next ID token sign-in is refused with. */
		refusal: null as
			| { status: number; msg: string }
			| { status: number; error_description: string }
			| null,
		/** What renewing answers instead of new tokens. */
		refreshStatus: 200,
		/** How long the next ID token sign-in takes. */
		delay: 0,
		/** How long renewals and database answers take. */
		refreshDelay: 0,
		databaseDelay: 0,
		/** Seconds the next access tokens last. */
		expiresIn: 3600,
		/** A gateway that refuses the key: no `error_code`, unlike the auth server. */
		gateway: false,
		/** Answer the auth routes with a redirect to one that would work. */
		redirect: false,
		/** Open a session, then answer the sign-in with half a reply. */
		garbled: false,
		/** Access tokens the database answers 401 to. */
		rejected: (_token: string): boolean => false,
		/** What signing out with this access token answers. */
		logout: (_token: string): number => 204,
		issued: 0,
		requests: [] as { path: string; body: string; headers: Headers }[],
	});
	const state = fresh();
	const refused = (status: number) =>
		Response.json(
			{ code: status, error_code: "refresh_token_not_found", msg: "Refused" },
			{ status },
		);
	const tokens = () => {
		const n = ++state.issued;
		return Response.json({
			access_token: `server-access-${n}`,
			refresh_token: `server-refresh-${n}`,
			expires_in: state.expiresIn,
		});
	};
	const server: ReturnType<typeof Bun.serve> = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request): Promise<Response> {
			const { pathname, search, searchParams } = new URL(request.url);
			const body = await request.text();
			const { headers } = request;
			state.requests.push({ path: pathname + search, body, headers });
			// Somewhere that would answer, if the redirect were followed.
			if (pathname === "/rest/v1/elsewhere")
				return new Response(null, {
					status: 302,
					headers: { location: "/rest/v1/there" },
				});
			if (pathname.startsWith("/rest/v1/")) {
				await Bun.sleep(state.databaseDelay);
				const token = headers.get("authorization")?.slice(7) ?? "";
				return state.rejected(token)
					? new Response(null, { status: 401 })
					: Response.json({ token, body });
			}
			if (!pathname.startsWith("/auth/v1/"))
				return new Response(null, { status: 404 });
			if (state.gateway)
				return Response.json({ message: "Invalid API key" }, { status: 401 });
			if (state.redirect && !pathname.startsWith("/auth/v1/moved/"))
				return new Response(null, {
					status: 307,
					headers: {
						location: `/auth/v1/moved/${pathname.slice(9)}${search}`,
					},
				});
			if (pathname.endsWith("/logout")) {
				const token = headers.get("authorization")?.slice(7) ?? "";
				const status = state.logout(token);
				return status === 401 || status === 403
					? refused(status)
					: new Response(null, { status });
			}
			if (searchParams.get("grant_type") === "refresh_token") {
				await Bun.sleep(state.refreshDelay);
				return state.refreshStatus === 200
					? tokens()
					: refused(state.refreshStatus);
			}
			if (state.garbled)
				return Response.json({ access_token: "server-access-garbled" });
			const { refusal, delay } = state;
			state.delay = 0;
			await Bun.sleep(delay);
			return refusal
				? Response.json(refusal, { status: refusal.status })
				: tokens();
		},
	});
	return {
		url: `http://127.0.0.1:${server.port}`,
		state,
		reset: () => Object.assign(state, fresh()),
		stop: () => server.stop(true),
	};
}
