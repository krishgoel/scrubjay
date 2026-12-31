# Develop Scrubjay

```sh
bun install
bun run check
bun run test
bun run build
bun run demo    # opens the app on invented data; quit from its menu bar icon
```

To build the app for your own project: copy `apps/desktop/.env.example` to `apps/desktop/.env` and fill it in, then run `bun run --filter @scrubjay/desktop package`.
To build an app to give to others, run `bun run --filter @scrubjay/desktop package -- --public`: it makes `apps/desktop/dist/Scrubjay-<version>-arm64.dmg`, which carries no project and asks each person for their own ([supabase/README.md](../supabase/README.md)).
Quit Scrubjay if it is running, drag `apps/desktop/dist/Scrubjay.app` into Applications and open it.
macOS may ask for permission to open the Scrubjay Keychain entry again after a local rebuild.
