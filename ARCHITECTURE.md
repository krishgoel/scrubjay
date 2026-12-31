# Architecture

This file records boundaries, decisions and where code goes. Behaviour is documented in comments next to the code that has it.

Scrubjay has three parts: a Mac app on the user's machine, a Supabase project the user owns, and static web pages. Folders are created when their first code is written.

## Where code goes

| Path | Holds |
| --- | --- |
| `apps/desktop` | The Electron app: menu bar, window, collectors, login and routine. `src/main` is the main process, except `src/main/sync/worker.ts`: a utility process that runs the parsers, whose replies main checks. It protects against crashes, not hostile code: it runs with the same file access as the app. `src/renderer` is the window. |
| `packages/core` | Schemas, tool contracts and the sources' names. |
| `packages/sources` | One folder per source: `FORMAT.md`, schema, fixtures and a pure parser. |
| `packages/ui` | Screens. |
| `supabase` | Migrations, access rules, tests and the MCP server (`functions/mcp`). |
| `site` | The GitHub Pages approval page and the separate static landing page. |

Before merging a change to the app, run `bun run --filter @scrubjay/desktop smoke` on a Mac: CI runs it only after the merge.

## Import rules

Biome enforces these (`biome.json`).

| Path | May not import |
| --- | --- |
| `packages/core` | any other workspace |
| `packages/sources` | workspaces other than `core`, Electron, network modules or globals |
| `packages/ui` | workspaces other than `core`, Electron, Node |
| `apps/desktop/src/renderer` | Electron, Node, main-process code |
| `site` | anything else in the repo |

## Data

Every table has row level security, forced.
