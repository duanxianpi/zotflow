/**
 * What each bundle may contain (AGENTS.md, "Layout").
 *
 * Two copies of Dexie in one app fail at run time ("Two different versions
 * of Dexie loaded"), and worker code in the main bundle is dead weight that
 * also breaks the thread split. ESLint catches a forbidden import where it is
 * written; this catches one that arrives indirectly, through any chain of
 * modules, by building both bundles and reading what went in.
 *
 * The builds mirror esbuild.config.mjs, with the `virtual:` modules (the
 * inlined worker and Reader resources) stubbed: their contents are built
 * separately and arrive as strings.
 */
import { build } from "esbuild";
import { builtinModules } from "node:module";
import { describe, expect, it } from "vitest";

import type { Plugin } from "esbuild";

const stubVirtual: Plugin = {
    name: "stub-virtual",
    setup(b) {
        b.onResolve({ filter: /^virtual:/ }, (args) => ({
            path: args.path,
            namespace: "stub",
        }));
        b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            contents:
                "export default ''; export function resourceKeys() { return []; }",
            loader: "js",
        }));
    },
};

async function inputs(
    entry: string,
    options: { format: "cjs" | "iife"; conditions?: string[] },
): Promise<string[]> {
    const result = await build({
        entryPoints: [entry],
        bundle: true,
        write: false,
        metafile: true,
        logLevel: "silent",
        outfile: "out.js",
        platform: "browser",
        plugins: [stubVirtual],
        tsconfig: "tsconfig.base.json",
        external: [
            "obsidian",
            "electron",
            "@codemirror/*",
            "@lezer/*",
            ...builtinModules,
        ],
        ...options,
    });
    return Object.keys(result.metafile.inputs);
}

/** Files of every module's `layer` folder, e.g. src/modules/sync/worker/. */
const layerFiles = (paths: string[], layer: "worker" | "main") =>
    paths.filter((p) =>
        new RegExp(`^src/(?:app|modules/[^/]+)/${layer}/`).test(p),
    );

describe("bundle boundaries", () => {
    it("keeps Dexie and worker code out of the main bundle", async () => {
        const main = await inputs("src/main.ts", { format: "cjs" });
        expect(main).toContain("src/main.ts");

        expect(main.filter((p) => p.includes("node_modules/dexie/"))).toEqual(
            [],
        );
        expect(layerFiles(main, "worker")).toEqual([]);
    }, 60_000);

    it("keeps main-thread code and React out of the worker bundle", async () => {
        const worker = await inputs("src/app/worker/entry.ts", {
            format: "iife",
            conditions: ["worker"],
        });
        expect(worker).toContain("src/app/worker/entry.ts");

        expect(
            worker.filter((p) => /node_modules\/react(-dom)?\//.test(p)),
        ).toEqual([]);
        expect(layerFiles(worker, "main")).toEqual([]);
        expect(worker.filter((p) => p.startsWith("src/ui-kit/"))).toEqual([]);
        expect(worker).not.toContain("src/main.ts");
    }, 60_000);
});
