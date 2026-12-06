import path from "node:path";
import { defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig(({ mode }) => ({
    // Resolves the `baseUrl: "src"` imports (`common/error`, `app/main`, `modules/sync/worker`, …)
    // so tests import modules by the same specifier the source does. Every
    // project is listed: the plugin applies a project's paths only to the
    // files that project includes.
    plugins: [
        tsconfigPaths({
            projects: [
                "tsconfig.neutral.json",
                "tsconfig.worker.json",
                "tsconfig.main.json",
                "tests/tsconfig.json",
            ],
        }),
    ],
    resolve: {
        alias: {
            // The obsidian package ships types only. Main-thread modules a
            // test pulls in may import its runtime: an inert stub that throws
            // if a test ever calls into it.
            obsidian: path.resolve(
                import.meta.dirname,
                "tests/stubs/obsidian.ts",
            ),
        },
    },
    test: {
        environment: "node",
        include: ["tests/**/*.test.ts"],
        // An in-memory IndexedDB for the store (tests/setup.ts).
        setupFiles: ["tests/setup.ts"],
        // Each file gets a fresh worker, so module state in one suite never
        // leaks into another.
        isolate: true,
        // `--mode local-backend` runs the sync suites against the Local
        // backend (npm run test:sync-local), on any shell.
        env: mode === "local-backend" ? { ZF_BACKEND: "local" } : {},
        coverage: {
            provider: "v8",
            // Opt-in per run: `npm run test:coverage -- --coverage.include=...`
            // narrows it to whatever is being worked on. There is no global
            // threshold — the number is a map of what is untested, not a gate.
            include: ["src/**/*.ts"],
            reporter: ["text", "html"],
        },
    },
}));
