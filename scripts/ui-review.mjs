// The UI review: a plugin for the test vault that lists every dialog and
// notice of ZotFlow and shows each with a click (dev/ui-review). Built on
// its own; nothing of it is in the released main.js.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import esbuild from "esbuild";

import { pluginDir, REPO_ROOT } from "./obsidian-harness.mjs";
import { bundleStyles } from "./styles.mjs";
import { scanUi } from "./ui-scan.mjs";

export const UI_REVIEW_ID = "zotflow-ui-review";

/** `virtual:ui-scan`: the notices and confirmations of src/ as it is now. */
const scanPlugin = {
    name: "ui-scan",
    setup(build) {
        build.onResolve({ filter: /^virtual:ui-scan$/ }, ({ path }) => ({
            path,
            namespace: "ui-scan",
        }));
        build.onLoad({ filter: /.*/, namespace: "ui-scan" }, () => ({
            contents: JSON.stringify(scanUi(join(REPO_ROOT, "src"))),
            loader: "json",
        }));
    },
};

export async function bundleUiReview() {
    const result = await esbuild.build({
        absWorkingDir: REPO_ROOT,
        entryPoints: ["dev/ui-review/main.ts"],
        bundle: true,
        write: false,
        format: "cjs",
        target: "es2022",
        platform: "browser",
        tsconfig: "tsconfig.base.json",
        external: ["obsidian"],
        plugins: [scanPlugin],
    });
    return result.outputFiles[0].text;
}

/** Build the review into the test vault's plugin folder. */
export async function installUiReview(config) {
    const code = await bundleUiReview();
    const dir = pluginDir(config, UI_REVIEW_ID);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "main.js"), code);
    writeFileSync(
        join(dir, "manifest.json"),
        `${JSON.stringify(
            {
                id: UI_REVIEW_ID,
                name: "ZotFlow UI review",
                version: "0.0.0",
                minAppVersion: "1.13.0",
                description: "Every dialog and notice of ZotFlow.",
                author: "ZotFlow",
            },
            null,
            4,
        )}\n`,
    );
    // ZotFlow's own styles too: the running plugin's may be older.
    writeFileSync(
        join(dir, "styles.css"),
        [
            await bundleStyles(REPO_ROOT),
            readFileSync(join(REPO_ROOT, "dev/ui-review/styles.css"), "utf8"),
        ].join("\n"),
    );
}
