<img src="apps/desktop/resources/icon.png" width="96" alt="">

# Scrubjay

A Mac menu bar app and a Supabase project that keep your meetings and AI conversations in a place you own, searchable, and readable and writable by any AI over MCP.

**Status:** early, not usable yet.

```sh
bun install
bun run check
bun run test
bun run build
bun run demo    # opens the app on invented data; quit from its menu bar icon (right click)
```

To install on your Mac: copy `apps/desktop/.env.example` to `apps/desktop/.env` and fill it in, then run `bun run --filter @scrubjay/desktop package`.
To build an app to give to others, run `bun run --filter @scrubjay/desktop package -- --public`: it carries no project, and asks each person for their own ([supabase/README.md](supabase/README.md)).
Quit Scrubjay if it is running, drag `apps/desktop/dist/Scrubjay.app` into Applications and open it.
It is signed only for this Mac, so after each rebuild macOS asks for your login password to open "Scrubjay Safe Storage": choose Always Allow.

## License

[MIT](LICENSE)
