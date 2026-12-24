// A local stand-in for the two Supabase auth routes sign-in uses, for tests.
export function standInSupabase() {
	const state = {
		/** What the next ID token sign-in is refused with. */
		refusal: null as { status: number; msg: string } | null,
		/** How long the next ID token sign-in takes. */
		delay: 0,
		requests: [] as { path: string; body: string }[],
	};
	const server: ReturnType<typeof Bun.serve> = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request): Promise<Response> {
			const url = new URL(request.url);
			const body = await request.text();
			state.requests.push({ path: url.pathname, body });
			if (url.pathname === "/auth/v1/logout")
				return new Response(null, { status: 204 });
			if (
				url.pathname !== "/auth/v1/token" ||
				url.searchParams.get("grant_type") !== "id_token"
			)
				return new Response(null, { status: 404 });
			const { refusal, delay } = state;
			state.delay = 0;
			await Bun.sleep(delay);
			if (refusal)
				return Response.json(
					{ code: refusal.status, msg: refusal.msg },
					{ status: refusal.status },
				);
			return Response.json({
				access_token: "supabase-access",
				refresh_token: "supabase-refresh",
				token_type: "bearer",
				expires_in: 3600,
				expires_at: Math.floor(Date.now() / 1000) + 3600,
				user: { id: "00000000-0000-4000-8000-000000000001", aud: "a" },
			});
		},
	});
	return {
		url: `http://127.0.0.1:${server.port}`,
		state,
		stop: () => server.stop(true),
	};
}
