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
		anonKey: env("SUPABASE_ANON_KEY"),
	}),
);
