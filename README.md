<img src="apps/desktop/resources/icon.png" width="96" alt="">

# Scrubjay

A Mac menu bar app and a Supabase project that keep your meetings and AI conversations in a place you own, searchable, and readable and writable by any AI over MCP.

**Status:** early. You need your own Supabase project ([how to set one up](supabase/README.md)) and a ChatGPT account to sign in with.

## Install

Scrubjay runs on Macs with Apple silicon and macOS 13 or later. Download the `.dmg` from the [latest release](https://github.com/krishgoel/scrubjay/releases/latest), open it and drag Scrubjay to Applications.

The app isn't notarized by Apple, so macOS blocks it the first time. Open System Settings > Privacy & Security and choose Open Anyway, or run:

```sh
xattr -dr com.apple.quarantine /Applications/Scrubjay.app
```

Scrubjay lives in the menu bar. The first time, it asks for your Supabase project's address and publishable key.

## Build it yourself

```sh
bun install
bun run check
bun run test
bun run build
bun run demo    # opens the app on invented data; quit from its menu bar icon (right click)
```

To build the app for your own project: copy `apps/desktop/.env.example` to `apps/desktop/.env` and fill it in, then run `bun run --filter @scrubjay/desktop package`.
To build an app to give to others, run `bun run --filter @scrubjay/desktop package -- --public`: it makes `apps/desktop/dist/Scrubjay-<version>-arm64.dmg`, which carries no project and asks each person for their own ([supabase/README.md](supabase/README.md)).
Quit Scrubjay if it is running, drag `apps/desktop/dist/Scrubjay.app` into Applications and open it.
It is signed only for this Mac, so after each rebuild macOS asks for your login password to open "Scrubjay Safe Storage": choose Always Allow.

## License

[MIT](LICENSE)
