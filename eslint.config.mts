import fs from "node:fs";
import path from "node:path";
import obsidianmd from "eslint-plugin-obsidianmd";
import globals from "globals";
import { defineConfig, globalIgnores } from "eslint/config";

/* -------------------------------------------------------------------------- */
/*  Boundaries of the layout (AGENTS.md, "Layout")                            */
/* -------------------------------------------------------------------------- */

// src/ holds src/main.ts (the plugin entry), src/common, src/ui-kit, the
// composition roots in src/app and one folder per module in src/modules,
// each split into protocol/, core/, worker/ and main/ as needed. A module is named by its
// import root (`app`, `modules/sync`), which is also its folder under src/.
// The rules are generated from the folders that exist, so a module that
// arrives is covered without editing this file.
//
// These rules see import specifiers: which thread may import what, and
// that another module's worker/ or main/ is reached through its index.
// What needs the whole tree — relative imports leaving their folder, cycles
// between modules — is checked by tests/app/layout.test.ts.
const MODULES_DIR = path.join(import.meta.dirname, "src", "modules");
const MODULES = [
    "app",
    ...(fs.existsSync(MODULES_DIR)
        ? fs
              .readdirSync(MODULES_DIR, { withFileTypes: true })
              .filter((entry) => entry.isDirectory())
              .map((entry) => `modules/${entry.name}`)
        : []),
];

const alt = (names: readonly string[]) =>
    names.length === 0
        ? "(?!)"
        : `(?:${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`;
const MODULE = alt(MODULES);

// core/ is neutral code that also stays independent of the protocol.
type Runtime = "neutral" | "core" | "worker" | "main";

// What a feature receives when it registers (AppContext, Feature, Logger,
// Notifier): main-thread code of any module may import these types, never
// values, from the composition root. Worker and neutral code stay out
// through their own rules.
const CONTEXT_TYPES = "app/main/context$";

// The rule's options from the Obsidian preset (axios, moment, …): an override
// replaces them, so every boundary config carries them along.
const OBSIDIAN_RESTRICTED_PATHS: unknown[] = (() => {
    for (const config of obsidianmd.configs.recommended as Iterable<{
        rules?: Record<string, unknown>;
    }>) {
        const rule = config.rules?.["@typescript-eslint/no-restricted-imports"];
        if (Array.isArray(rule)) return rule.slice(1) as unknown[];
    }
    return [];
})();

// Pattern regexes are case-insensitive unless told otherwise, which would
// make `Main` match `main`.
const restrict = (
    regex: string,
    message: string,
    allowTypeImports = false,
) => ({
    regex,
    message,
    caseSensitive: true,
    allowTypeImports,
});

/**
 * Import restrictions for files of `module` (`null`: src/common or
 * src/ui-kit) running on `runtime`.
 */
function boundaries(files: string[], module: string | null, runtime: Runtime) {
    const patterns = [
        restrict(
            `(?:^|/)legacy/`,
            "legacy/ is the old code being moved out: move what you need, never import it.",
        ),
        restrict(
            module === null
                ? `^(?!${CONTEXT_TYPES})${MODULE}/(?:worker|main)/`
                : `^(?!${alt([module])}/|${CONTEXT_TYPES})${MODULE}/(?:worker|main)/`,
            "Import another module's worker/ or main/ only through its index (`module/worker`, `module/main`).",
        ),
    ];
    if (module !== "app") {
        patterns.push(
            restrict(
                `^(?!${CONTEXT_TYPES})app/(?:worker|main)(?:/|$)`,
                "Only the entry points import the composition roots.",
            ),
            restrict(
                `^${CONTEXT_TYPES}`,
                "Features take the context's types only (`import type`); everything else arrives in ctx.",
                true,
            ),
        );
    }
    const paths: unknown[] = [...OBSIDIAN_RESTRICTED_PATHS];
    if (runtime === "neutral" || runtime === "core") {
        patterns.push(
            restrict(
                `^${MODULE}/(?:worker|main)(?:/|$)|^ui-kit(?:/|$)`,
                "protocol/, core/ and src/common belong to neither thread: no worker/ or main/ code.",
            ),
            restrict(
                `^(?:obsidian|dexie|react|react-dom)(?:/|$)`,
                "protocol/, core/ and src/common belong to neither thread: no Obsidian, Dexie or React.",
            ),
        );
        if (module === null) {
            patterns.push(
                restrict(
                    `^${MODULE}/`,
                    "src/common is the bottom layer: it imports no module.",
                ),
            );
        }
    }
    if (runtime === "core") {
        patterns.push(
            restrict(
                `(?:^|/)protocol(?:/|$)`,
                "core/ holds the module's model and rules, independent of how threads talk: protocol/ may import core/, never the reverse.",
            ),
        );
    }
    if (runtime === "worker") {
        patterns.push(
            restrict(
                `^${MODULE}/main(?:/|$)|^ui-kit(?:/|$)`,
                "Worker code does not import main-thread code.",
            ),
            restrict(
                `^(?:react|react-dom)(?:/|$)`,
                "Worker code does not import React.",
            ),
            restrict(
                `^obsidian$`,
                "The worker has no Obsidian API: type imports only, everything else through a host.",
                true,
            ),
        );
    }
    if (runtime === "main") {
        patterns.push(
            restrict(
                `^${MODULE}/worker(?:/|$)|^dexie(?:/|$)`,
                "Main-thread code does not import worker code or Dexie: call the worker through ctx.worker.",
            ),
        );
    }
    return {
        files,
        rules: {
            "@typescript-eslint/no-restricted-imports": [
                "error",
                { paths, patterns },
            ],
        },
    };
}

const ts = (dir: string) => [`${dir}/**/*.ts`, `${dir}/**/*.tsx`];
const BOUNDARY_CONFIGS = [
    boundaries(ts("src/common"), null, "neutral"),
    boundaries(ts("src/ui-kit"), null, "main"),
    // The plugin entry belongs to app: it starts the main composition root.
    boundaries(["src/main.ts"], "app", "main"),
    ...MODULES.flatMap((module) => [
        boundaries(ts(`src/${module}/protocol`), module, "neutral"),
        boundaries(ts(`src/${module}/core`), module, "core"),
        boundaries(ts(`src/${module}/worker`), module, "worker"),
        boundaries(ts(`src/${module}/main`), module, "main"),
    ]),
];

/** Selectors for writes of sync state outside its one writer. */
const SYNC_STATE_WRITES = [
    {
        selector:
            "CallExpression[callee.property.name=/^(put|add|update|bulkPut|bulkAdd|modify)$/] ObjectExpression > Property[key.name=/^(syncStatus|synced|localRevision|localOnly)$/]",
        message:
            "Write sync state only through store/core/decide + transact, or store/worker/mutate.",
    },
    {
        selector:
            "AssignmentExpression > MemberExpression.left[property.name=/^(syncStatus|synced|localRevision|localOnly)$/]",
        message:
            "Write sync state only through store/core/decide + transact, or store/worker/mutate.",
    },
    {
        selector:
            "CallExpression[callee.object.property.name='items'][callee.property.name=/^(update|modify)$/] Property[key.name='version']",
        message:
            "An item's version is sync state: write it through store/core/decide + transact.",
    },
    {
        selector:
            "CallExpression[callee.object.property.name=/^(syncCache|syncDeleteLog|syncConflicts|syncGroups|syncQueue|uploadJournal)$/][callee.property.name=/^(put|add|update|delete|bulkPut|bulkAdd|bulkDelete|clear|modify)$/]",
        message:
            "The sync tables are written only through transact (store/worker/commit.ts).",
    },
];

/** Every table of the store's database (src/modules/store/worker/db.ts). */
const DB_TABLES = [
    "keys",
    "groups",
    "items",
    "collections",
    "libraries",
    "files",
    "cslCache",
    "syncCache",
    "syncDeleteLog",
    "syncConflicts",
    "syncGroups",
    "syncQueue",
    "uploadJournal",
    "meta",
].join("|");
const DB_WRITES =
    "put|add|update|delete|bulkPut|bulkAdd|bulkUpdate|bulkDelete|clear|modify";
const STORE_WRITES_ONLY =
    "Only src/modules/store/worker writes the database: use transact, or a store operation.";

export default defineConfig(
    globalIgnores([
        "node_modules",
        "dist",
        // Vitest's v8 reporter output — generated, gitignored, and its vendored
        // prettify.js/sorter.js belong to no tsconfig, so the type-aware rules
        // could only ever report them as parse errors.
        "coverage/**",
        // live:obsidian harness state: a vault with linked main.js and an
        // Obsidian profile full of Chromium caches.
        ".obsidian-test/**",
        // Internal docs (gitignored), including the logo generator scripts,
        // which belong to no tsconfig.
        "docs/**",
        "reader/reader/**",
        "note-editor/note-editor/**",
        "versions.json",
        "main.js",
        "package.json",
        "package-lock.json",
        "tsconfig.json",
        "tsconfig.*.json",
        // The old code being moved out (see AGENTS.md, "Layout"). It is read,
        // not built: lint it again in the module that takes it over.
        "legacy/**",
        // Claude Code worktrees: whole checkouts of this repository, each
        // linted from its own root.
        ".claude/**",
    ]),
    {
        languageOptions: {
            globals: {
                ...globals.browser,
            },
            parserOptions: {
                projectService: {
                    allowDefaultProject: [
                        "eslint.config.mts",
                        "manifest.json",
                        "vitest.config.ts",
                        "esbuild.config.mjs",
                        "version-bump.mjs",
                        // Scripts use their own scripts/tsconfig.json.
                    ],
                    // The root tsconfig.json is a solution file with no
                    // options; the loose Node files above take the scripts'.
                    defaultProject: "scripts/tsconfig.json",
                },
                tsconfigRootDir: import.meta.dirname,
                extraFileExtensions: [".json"],
            },
        },
    },
    ...obsidianmd.configs.recommended,
    {
        rules: {
            // The preset ships this as `fixToUnknown: true`, which makes a bare
            // `eslint --fix` silently rewrite every `any` in the repo to
            // `unknown`. ESLint goes quiet and `tsc` breaks — the one outcome
            // worse than the warning itself. Keep the warning, drop the fixer;
            // widening an `any` is a judgement call, not a mechanical edit.
            "@typescript-eslint/no-explicit-any": [
                "warn",
                { fixToUnknown: false },
            ],
            // Obsidian's store guideline on UI capitalisation. Not a code-health
            // signal, and it can only be satisfied by editing user-visible
            // strings, so it drowns out the rules that do point at defects.
            "obsidianmd/ui/sentence-case": "off",
        },
    },
    {
        // Sync state is written in one place (docs/sync-architecture.md §6):
        // decisions are pure functions, written by one committer; local edits
        // go through one mutation path. A sync field written anywhere else is
        // a transition nobody reviewed against the rest. Only worker code can
        // write the DB. The pure rules that decide the state
        // (store/core/decide.ts, migrate-v7.ts) write nothing, so they are
        // not covered.
        // Inside the store, only commit.ts and mutate.ts write it.
        files: ["src/modules/store/worker/**/*.ts"],
        ignores: [
            "src/modules/store/worker/commit.ts",
            "src/modules/store/worker/mutate.ts",
        ],
        rules: {
            "no-restricted-syntax": ["error", ...SYNC_STATE_WRITES],
        },
    },
    {
        // The store is the one writer of the database (refactor step 2):
        // outside src/modules/store/worker, worker code reads tables but
        // never writes one or opens a read-write transaction. It asks a
        // store function instead, which keeps each write's transaction and
        // order in one reviewed place. The sync-state rules hold here too.
        files: ["src/app/worker/**/*.ts", "src/modules/*/worker/**/*.ts"],
        ignores: ["src/modules/store/worker/**"],
        rules: {
            "no-restricted-syntax": [
                "error",
                ...SYNC_STATE_WRITES,
                {
                    selector: `CallExpression[callee.object.property.name=/^(${DB_TABLES})$/][callee.property.name=/^(${DB_WRITES})$/]`,
                    message: STORE_WRITES_ONLY,
                },
                {
                    selector: `CallExpression[callee.object.callee.property.name='table'][callee.property.name=/^(${DB_WRITES})$/]`,
                    message: STORE_WRITES_ONLY,
                },
                {
                    // A Dexie collection's delete() takes no argument;
                    // a Map's or a Set's takes one.
                    selector:
                        "CallExpression[callee.property.name='delete'][arguments.length=0]",
                    message: STORE_WRITES_ONLY,
                },
                {
                    selector: "CallExpression[callee.property.name='modify']",
                    message: STORE_WRITES_ONLY,
                },
                {
                    selector:
                        "CallExpression[callee.property.name='transaction'][arguments.0.value=/^rw/]",
                    message: STORE_WRITES_ONLY,
                },
            ],
        },
    },
    {
        // A module lays out by the size of its container: the same page is in
        // a window, next to a note and on a tablet's half screen, and that
        // changes while it is open. What the device can do is another matter.
        files: ["src/modules/*/main/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-syntax": [
                "error",
                {
                    selector:
                        "MemberExpression[object.name='Platform'][property.name=/^is(Phone|Tablet|Mobile)$/]",
                    message:
                        "Lay out by the container: @container in CSS, or useFits (ui-kit/use-fits).",
                },
            ],
        },
    },
    {
        // TypeScript resolves identifiers itself, and does it with the ambient
        // declarations in `src/types` in scope. `no-undef` has neither, so on
        // `.d.ts` and `.tsx` it reports things like `Scope` and the `react-jsx`
        // runtime's `React` as undefined. Every hit is a false positive.
        files: ["**/*.{ts,tsx,mts,cts}"],
        rules: {
            "no-undef": "off",
        },
    },
    {
        // Node-only tooling and tests never reach the mobile plugin bundle.
        files: [
            "scripts/**",
            "esbuild.config.mjs",
            "eslint.config.mts",
            "version-bump.mjs",
            "tests/**/*.ts",
            "tests/live/**/*.mjs",
            "vitest.config.ts",
        ],
        languageOptions: {
            globals: {
                ...globals.node,
            },
        },
        rules: {
            "obsidianmd/no-nodejs-modules": "off",
            "obsidianmd/rule-custom-message": "off",
            "no-restricted-globals": "off",
            // The live:obsidian harness creates its own vault, so the config
            // folder is known to be `.obsidian`.
            "obsidianmd/hardcoded-config-path": "off",
        },
    },
    {
        // Test code is not plugin code. The obsidianmd rules exist to keep the
        // shipped bundle mobile- and popout-safe; the fixtures deliberately
        // replace `globalThis.fetch` and poke at browser globals, which is the
        // whole mechanism that lets services be tested without a real Obsidian.
        // The `no-unsafe-*` family is off because assertions run against
        // untyped API payloads, where narrowing every access adds noise
        // without catching anything.
        files: ["tests/**/*.ts", "vitest.config.ts"],
        rules: {
            "obsidianmd/no-global-this": "off",
            // No popout window — and no `window` at all — in the Node runner.
            "obsidianmd/prefer-window-timers": "off",
            "@typescript-eslint/no-explicit-any": "off",
            "@typescript-eslint/no-unsafe-argument": "off",
            "@typescript-eslint/no-unsafe-assignment": "off",
            "@typescript-eslint/no-unsafe-member-access": "off",
            "@typescript-eslint/no-unsafe-return": "off",
            "@typescript-eslint/no-unsafe-call": "off",
        },
    },
    ...BOUNDARY_CONFIGS,
);
