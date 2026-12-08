// The test Obsidian, ready for live sync tests: the page helper (page.ts)
// attached to the plugin, and the setup checked. Changes no setting: what is
// not as the tests need it, it says.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { clearTimeout, setTimeout } from "node:timers";

import esbuild from "esbuild";

import {
    Harness,
    loadConfig,
    pluginDir,
    REPO_ROOT,
} from "../../../scripts/obsidian-harness.mjs";
import { clientFor } from "../../../scripts/zotero-fixtures-lib.mjs";

/** The only library the live tests may change. */
const TEST_LIBRARY = "groups/6375464";
export const LIBRARY_ID = Number(TEST_LIBRARY.split("/")[1]);

/** A call into the page that takes longer fails. */
const CALL_TIMEOUT_MS = 600_000;

async function bundlePage() {
    const result = await esbuild.build({
        absWorkingDir: REPO_ROOT,
        entryPoints: ["tests/live/sync/page.ts"],
        bundle: true,
        write: false,
        format: "iife",
        globalName: "__zfLiveModule",
        target: "es2022",
        platform: "browser",
        tsconfig: "tsconfig.base.json",
    });
    // A `var` of the evaluated script is not a property of `window`.
    return `${result.outputFiles[0].text}\nwindow.__zfLiveModule = __zfLiveModule;`;
}

/** The tests run the build: it has to be of the source as it is now. */
function checkBuild(config) {
    const built = join(REPO_ROOT, "main.js");
    if (!existsSync(built)) {
        throw new Error('No main.js: run "npm run build:plugin"');
    }
    const { mtimeMs } = statSync(built);
    const newer = readdirSync(join(REPO_ROOT, "src"), {
        recursive: true,
        withFileTypes: true,
    }).find(
        (f) =>
            f.isFile() &&
            statSync(join(f.parentPath, f.name)).mtimeMs > mtimeMs,
    );
    if (newer) {
        throw new Error(
            `${newer.name} is newer than main.js: run "npm run build:plugin"`,
        );
    }
    const installed = join(pluginDir(config), "main.js");
    if (
        !existsSync(installed) ||
        !readFileSync(installed).equals(readFileSync(built))
    ) {
        throw new Error(
            'The test vault has another build: run "npm run live:obsidian -- reload"',
        );
    }
}

function checkLibraries(libraries) {
    const group = libraries.find((l) => l.id === LIBRARY_ID);
    if (group?.mode !== "bidirectional") {
        throw new Error(
            `Set the test group (${LIBRARY_ID}) to bidirectional in the test vault's Zotero settings; it is ${group?.mode ?? "not there"}`,
        );
    }
    const others = libraries.filter(
        (l) => l.id !== LIBRARY_ID && l.mode !== "ignored",
    );
    if (others.length > 0) {
        throw new Error(
            `Set every other library to ignored in the test vault's Zotero settings: ${others.map((l) => l.name).join(", ")}`,
        );
    }
}

/**
 * Attach to the test Obsidian. `backend` is the side the plugin is connected
 * to, `client` a client of our own on that side, `call` runs a function of
 * page.ts's `api`. `close` leaves the plugin attached: run.mjs detaches it
 * after the last file.
 */
export async function openSession() {
    const config = loadConfig();
    if (config.fixtureLibrary !== TEST_LIBRARY) {
        throw new Error(
            `Live sync tests run on ${TEST_LIBRARY} only; "fixtureLibrary" is ${config.fixtureLibrary}`,
        );
    }
    checkBuild(config);
    const { page, disconnect } = await new Harness(config).playwright();

    async function call(name, ...args) {
        let timer;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(
                () => reject(new Error(`Obsidian did not answer: ${name}`)),
                CALL_TIMEOUT_MS,
            );
        });
        try {
            return await Promise.race([
                page.evaluate(
                    ([n, a]) => window.__zfLive.call(n, a),
                    [name, args],
                ),
                timeout,
            ]);
        } finally {
            clearTimeout(timer);
        }
    }
    const detach = () => page.evaluate(() => window.__zfLiveModule?.detach());

    try {
        await detach();
        await page.evaluate(await bundlePage());
        await page.evaluate(
            (id) => window.__zfLiveModule.attach(id),
            LIBRARY_ID,
        );
        const { backend } = await call("info");
        checkLibraries(await call("libraries"));
        const client = await clientFor(config, backend);
        return { backend, client, call, detach, close: disconnect };
    } catch (error) {
        await detach().catch(() => {});
        await disconnect();
        throw error;
    }
}
