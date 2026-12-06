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
  app/             composition roots: shared/ (RPC, events, hosts), worker/, main/
  common/          base code for the whole project; imports no module
  ui-kit/          main-thread presentational components
  modules/<name>/  one folder per module: main/, worker/, shared/ as needed
```

- `main/` runs on the main thread, `worker/` in the Web Worker. Code goes
  into a module's `shared/` only when both threads use it or it must stay
  pure (sync state machine, conflict merge, migration planning); everything
  else sits beside its caller. Name files by role: `rpc.ts`, `events.ts`,
  `settings.ts`, `schema.ts`.
- Another module's `shared/` may be imported directly; its `main/` or
  `worker/` only through that folder's `index.ts`.
- Imports use the path from `src`, no aliases: `modules/sync/worker`,
  `common/error`. Relative imports stay inside their own folder.
- Tests mirror the tree: `tests/modules/<name>/…`, `tests/common/…`.
- Enforced by the per-runtime TS projects (`tsconfig.{shared,worker,main}.json`),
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
