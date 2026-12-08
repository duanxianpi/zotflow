// Run the live sync tests in the test Obsidian, against the test group.
//
//   npm run live:sync                    every file
//   npm run live:sync -- pull conflicts  just these (names without .live.mjs)
//
// They run on the connection the test vault has: desktop Zotero or
// zotero.org. Needs the test Obsidian (npm run live:obsidian -- launch), a
// build of the current code (npm run build:plugin), and in
// .obsidian-test/config.json the test group and, for the side in use,
// zoteroApiKey or the key from "npm run live:fixtures -- authorize".
//
// Files run one at a time: they share one Obsidian and one library, and
// every test starts with a reset of both. Afterwards the plugin is reloaded
// without the tests' helper.
//
// The resets delete items in desktop Zotero and create them again under the
// same keys. Zotero's next sync then deletes those on zotero.org, so a Local
// run needs the steps in AFTER_LOCAL.
//
// Results: on stdout, and under .obsidian-test/live-sync/ as JUnit XML and
// the facts each test recorded, per connection.

import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import { LOCAL_DIR } from "../../../scripts/obsidian-harness.mjs";
import { openSession } from "./session.mjs";

const AFTER_LOCAL = `Before Zotero syncs on its own again:
  1. Sync Zotero. It may report an item that was not found.
  2. npm run live:fixtures -- apply   (puts the test items back on zotero.org)
  3. Sync Zotero again.`;

const here = import.meta.dirname;
const available = readdirSync(here)
    .filter((file) => file.endsWith(".live.mjs"))
    .map((file) => file.slice(0, -".live.mjs".length));

const wanted = process.argv.slice(2);
const unknown = wanted.filter((name) => !available.includes(name));
if (unknown.length > 0) {
    console.error(
        `No ${unknown.join(", ")}; there are ${available.join(", ")}`,
    );
    process.exit(1);
}

let session;
try {
    session = await openSession();
} catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
}
const { backend } = session;
console.log(
    backend === "local"
        ? "On desktop Zotero. Its automatic sync should be off while the tests run: it would change the library under them."
        : "On zotero.org.",
);

const out = join(LOCAL_DIR, "live-sync");
mkdirSync(out, { recursive: true });
rmSync(join(out, `facts-${backend}.jsonl`), { force: true });

const tests = spawn(
    process.execPath,
    [
        "--test",
        "--test-concurrency=1",
        "--test-reporter=spec",
        "--test-reporter-destination=stdout",
        "--test-reporter=junit",
        `--test-reporter-destination=${join(out, `results-${backend}.xml`)}`,
        ...(wanted.length > 0 ? wanted : available).map((name) =>
            join(here, `${name}.live.mjs`),
        ),
    ],
    { stdio: "inherit" },
);
// Ctrl+C reaches the tests too; wait for them, then clean up.
process.on("SIGINT", () => {});
const code = await new Promise((done) => {
    tests.once("exit", (status) => done(status ?? 1));
});
try {
    await session.detach();
} finally {
    await session.close();
}
if (backend === "local") console.log(AFTER_LOCAL);
process.exit(code);
