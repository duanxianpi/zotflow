# ZotFlow — Agent Guide

ZotFlow is an Obsidian community plugin (id `zotflow`, npm `obsidian-zotflow`,
AGPL-3.0-only, mobile-safe) that brings a Zotero library into Obsidian.

## Status: the 1.8 refactor

Branch `refactor/1.8` rebuilds `src/` from a clean tree, one module at a time.
The old code is in `legacy/` (`legacy/src`, `legacy/tests`), with its guide in
`legacy/AGENTS.md`; nothing builds, lints or tests it. Detailed rules for the
new code will be added here as the refactor settles.

## Layout

```
src/
  main.ts          plugin entry
  app/             composition roots: protocol/ (RPC, events, hosts), worker/, main/
  common/          base code for the whole project; imports no module
  ui-kit/          main-thread presentational components
  modules/<name>/  one folder per module: protocol/, core/, worker/, main/ as needed
```

- `main/` runs on the main thread, `worker/` in the Web Worker. A module has
  only the folders it needs; code used in one place sits beside its caller.
- `protocol/` defines what crosses the thread boundary: facades, events and
  data shapes made for the transfer. A domain type that happens to cross
  stays in `core/`, and `protocol/` imports it.
- `core/` holds the model and the pure rules the module owns (sync state
  machine, conflict merge, migration planning), not details of one
  implementation: Dexie tables, indexes and running a migration belong in
  `store/worker/`. `core/` never imports `protocol/`.
- Name files by role: `rpc.ts`, `events.ts`, `settings.ts`, `schema.ts`.
- Another module's `protocol/` and `core/` may be imported directly; its
  `main/` or `worker/` only through that folder's `index.ts`.
- Imports use the path from `src`, no aliases: `modules/sync/worker`,
  `common/error`. Relative imports stay inside their own folder.
- Tests mirror the tree: `tests/modules/<name>/…`, `tests/common/…`.
- Enforced by the per-runtime TS projects (`tsconfig.{neutral,worker,main}.json`),
  ESLint (`eslint.config.mts`), the bundle check
  (`tests/app/bundle-boundaries.test.ts`) and the layout test
  (`tests/app/layout.test.ts`: every file in place, no cycle between modules).

## Working rule

Ask the user before going ahead when:

- instructions conflict (this guide, `legacy/AGENTS.md`, the user's requests,
  the plan), or
- a decision comes up that no plan covers.

Do not settle either on your own.

## Commands

```bash
npm run typecheck     # tsc -b over every project
npm run build:plugin  # type-check main + worker, then esbuild
npm test              # lint + typecheck + vitest + script tests
```
