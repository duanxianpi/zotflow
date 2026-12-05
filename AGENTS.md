# ZotFlow — Agent Guide

ZotFlow is an Obsidian community plugin (id `zotflow`, npm `obsidian-zotflow`,
AGPL-3.0-only, mobile-safe) that brings a Zotero library into Obsidian.

## Status: the 1.8 refactor

Branch `refactor/1.8` rebuilds `src/` from a clean tree, one module at a time.
The old code is in `legacy/` (`legacy/src`, `legacy/tests`), with its guide in
`legacy/AGENTS.md`; nothing builds, lints or tests it. Detailed rules for the
new code will be added here as the refactor settles.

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
