/**
 * Every file in src/ has a place in the layout (AGENTS.md, "Layout"): the
 * TypeScript projects, the ESLint boundaries and the bundle check all find
 * code by these folders, so a file anywhere else would escape all three.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(import.meta.dirname, "../../src");
const PLACE =
    /^(?:main\.ts|(?:common|ui-kit)\/.+|app\/(?:contracts|worker|main)\/.+|modules\/[a-z][a-z0-9-]*\/(?:rules|contracts|worker|main)\/.+)$/;

function files(dir: string): string[] {
    return fs
        .readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name !== ".DS_Store")
        .map((entry) =>
            path
                .relative(SRC, path.join(entry.parentPath, entry.name))
                .split(path.sep)
                .join("/"),
        );
}

describe("src layout", () => {
    it("puts every file in common/, ui-kit/, app/ or a module layer", () => {
        const all = files(SRC);
        expect(all).toContain("main.ts");
        expect(all.filter((file) => !PLACE.test(file))).toEqual([]);
    });
});
