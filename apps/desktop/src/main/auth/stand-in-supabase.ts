// A local stand-in for the Supabase routes the app uses, for tests.
export function standInSupabase() {
	const fresh = () => ({
		/** What the next ID token sign-in is refused with. */
		refusal: null as { status: number; msg: string } | null,
		/** What renewing answers instead of new tokens. */
		refreshStatus: 200,
		/** How long the next ID token sign-in takes. */
		delay: 0,
		/** How long renewals and database answers take. */
		refreshDelay: 0,
		databaseDelay: 0,
		/** Seconds the next access tokens last. */
		expiresIn: 3600,
		/** Access tokens the database answers 401 to. */
		rejected: (_token: string): boolean => false,
		/** What signing out with this access token answers. */
		logout: (_token: string): number => 204,
		issued: 0,
		requests: [] as { path: string; body: string; headers: Headers }[],
	});
	const state = fresh();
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
			if (pathname === "/auth/v1/logout") {
				const token = headers.get("authorization")?.slice(7) ?? "";
				return new Response(null, { status: state.logout(token) });
			}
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
			if (pathname !== "/auth/v1/token")
				return new Response(null, { status: 404 });
			if (searchParams.get("grant_type") === "refresh_token") {
				await Bun.sleep(state.refreshDelay);
				return state.refreshStatus === 200
					? tokens()
					: new Response(null, { status: state.refreshStatus });
			}
			const { refusal, delay } = state;
			state.delay = 0;
			await Bun.sleep(delay);
			return refusal
				? Response.json({ msg: refusal.msg }, { status: refusal.status })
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
