# ZotFlow — Agent Guide

ZotFlow is an Obsidian community plugin (id `zotflow`, npm `obsidian-zotflow`,
AGPL-3.0-only, mobile-safe) that brings a Zotero library into Obsidian.

## Status: the 1.8 refactor

Branch `refactor/1.8` rebuilds `src/` from a clean tree, one module at a time.
The old code is in `legacy/` (`legacy/src`, `legacy/tests`,
`legacy/styles.css`), with its guide in `legacy/AGENTS.md`; nothing builds, lints or tests it. Detailed rules for the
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
- A module's `main/ui/` holds its interface: pages, modals, settings pages,
  and the hooks and display helpers only they use. The feature, stores and
  other logic stay directly in `main/`. `src/ui-kit` is for components
  several modules share.
- `protocol/` defines what crosses the thread boundary: facades, events and
  data shapes made for the transfer. A domain type that happens to cross
  stays in `core/`, and `protocol/` imports it.
- `core/` holds the model and the pure rules the module owns (sync state
  machine, conflict merge, migration planning), not details of one
  implementation: Dexie tables, indexes and running a migration belong in
  `store/worker/`. `core/` never imports `protocol/` (see below).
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

### `protocol/` imports `core/`, never the reverse

`core/` defines what exists in the domain and how its rules work.
`protocol/` decides which of it crosses threads, and in what shape.

Sync conflicts, for example: `core/` defines the conflict and the merge
rules; `protocol/` defines the request and the result of
`resolveConflict(...)`.

- A domain type that can be transferred as it is: `protocol/` imports it.
- A transfer format that combines fields, trims data or needs validation:
  the facade in `worker/` turns the request into the input `core/` takes,
  and the result back into the protocol type.

The rule covers `import type` too. When `core/` seems to need a type from
`protocol/`, ask who owns its meaning: move a domain concept to `core/`;
leave a shape made for communication in `protocol/` and convert it on the
calling side. RPC signatures and event formats can then change without
touching the domain rules. ESLint enforces the direction.

### Database writes

Only `modules/store/worker` writes the database (ESLint enforces it). Who
owns an atomic boundary depends on why the writes belong together:

- The steps of a feature belong together: the feature decides, with
  `transact(db, libraryID, async (tx) => …)`. Ending a download settles the
  journals and moves the cursor, for example, in `sync`.
- The data would be invalid if they were split, whoever calls: one store
  operation that runs its own transaction (`mutateItem`, `putAccount`,
  `deleteCollections`). Name it after the data, never after the feature's
  action. Reuse these first; add one only for a new data constraint.

In a transaction:

- Read what a write depends on through `tx`. Scanning for candidates may
  happen outside; then read each one again inside before deciding.
- Await nothing but `tx`. Requests and vault files come before or after;
  announce a change only after `transact` resolved.
- Never start one inside another; `transact` and the store's operations
  refuse to.

### Dialogs and notices

- To ask before an action, call `confirmDialog` (`ui-kit/confirm`): the
  action's button first, then Cancel; `destructive` for what deletes or
  discards. Pass the texts in an object literal.
- A modal with React content extends `ReactModal` (`ui-kit/ReactModal`); one
  with pages, such as the Activity Center, extends `PageModal`
  (`ui-kit/PageModal`): Escape and the back button go up one level before
  they close it. It is a window where there is room around it, else it
  fills the screen; the size decides, not the device. Its pages are built
  from `ui-kit/Page`.

`npm run live:ui` opens a tab in the test Obsidian that lists every dialog
and notice and shows each with a click.

- A notice or a confirmation needs nothing: `scripts/ui-scan.mjs` reads its
  texts from the source. Give a text as a string, a constant or a function
  that returns one, so that the scan can follow it.
- Any other new dialog gets its cases in `dev/ui-review/dialogs.ts`, or a line in
  `OPENED_ANY_TIME` there if everyday use opens it.

`npm test` fails when a dialog is missing or a text cannot be read.

### Styles

`styles.css` is built, not edited: `src/app/main/styles.css` imports every
stylesheet, in the order in which they apply.

- A module's rules are in its `main/ui/*.css`; what several modules use is in
  `ui-kit/styles.css`. A module uses its own classes and ui-kit's, no other
  module's.
- Name a class `zotflow-<module>-…`. Colours and fonts come from Obsidian's
  variables. Inside a `PageModal`, sizes, corners and tints are the `--zf-…`
  tokens of `ui-kit/surface.css`; elsewhere they are Obsidian's too.
- A module lays out by the size of its container (`@container`, or `useFits`
  where the parts change), not by device or window: no `.is-phone`,
  `.is-tablet` or `.is-mobile`, no `@media` on width or height, no
  `Platform.isPhone`, `isTablet` or `isMobile`. Only `ui-kit` asks for the
  device.
- Keep a responsive rule in the file of the rule it changes.
- A module that moves from `legacy/` takes its rules out of
  `legacy/styles.css`.

`tests/app/styles.test.ts` checks this, and that every class has a rule and a
user.

### New interface

1. Write down what the user comes to do, and the states: empty, loading,
   failed, very many, very long.
2. Draw it first only if the layout is new, phone before desktop.
3. Build it from `ui-kit`. A part that is missing starts in the module, and
   moves to `ui-kit` when a second module needs it.
4. Run `npm run live:ui -- shots` and look at every picture yourself. Fix
   what is wrong, then show the user `.obsidian-test/ui-shots/index.html`.
5. Connect the logic once the user agrees with the look.

The shots open every Activity Center page with the test vault's data, so a
new page needs no example; states that vault does not have are made up in
`dev/ui-review/activity-example.ts`. They are Chromium: iOS, the soft keyboard and safe
areas are checked on real devices at the end of a stage.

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
npm run live:ui       # every dialog and notice, in the test Obsidian
npm run live:ui -- shots        # every Activity Center page, all screen sizes
npm run live:ui -- shots phone  # only some sizes: phone,split,tablet,…
npm run live:sync     # sync against the real test group (tests/live/sync/run.mjs)
```
