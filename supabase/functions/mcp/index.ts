// Serving locally: put PUBLIC_SUPABASE_URL=http://127.0.0.1:<api port> in an env file, turn [edge_runtime] on in
// config.toml, then run `supabase functions serve --env-file <file>`. Tools need their database functions.
import { createHandler } from "./server.ts";

declare const Deno: {
	env: { get(name: string): string | undefined };
	serve(handler: (request: Request) => Promise<Response>): void;
};

const env = (name: string) => {
	const value = Deno.env.get(name);
	if (!value) throw new Error(`${name} is not set.`);
	return value;
};

const supabaseUrl = env("SUPABASE_URL");
Deno.serve(
	createHandler({
		supabaseUrl,
		// Only local serving needs this: there the function reaches the project by a container name.
		publicUrl: Deno.env.get("PUBLIC_SUPABASE_URL") ?? supabaseUrl,
		publishableKey: JSON.parse(env("SUPABASE_PUBLISHABLE_KEYS")).default,
	}),
);
