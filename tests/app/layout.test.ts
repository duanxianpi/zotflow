/**
 * Every file in src/ has a place in the layout: the TypeScript projects,
 * the ESLint boundaries and the bundle check all find code by these
 * folders, so a file anywhere else would escape all three. And the modules
 * in src/modules depend on each other in one direction only.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(import.meta.dirname, "../../src");
const PLACE =
    /^(?:main\.ts|(?:common|ui-kit)\/.+|app\/(?:protocol|worker|main)\/.+|modules\/[a-z][a-z0-9-]*\/(?:protocol|core|worker|main)\/.+)$/;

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

/** The folder a file belongs to: `modules/<name>`, `app`, `common`, … */
function owner(file: string): string {
    const [top, name] = file.split("/");
    return top === "modules" ? `modules/${name}` : (top ?? file);
}

/** Every import specifier of a source file, type-only and dynamic ones too. */
function specifiers(file: string): string[] {
    const text = fs.readFileSync(path.join(SRC, file), "utf8");
    const found: string[] = [];
    for (const match of text.matchAll(
        /(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g,
    )) {
        found.push(match[1]!);
    }
    return found;
}

/** Module-to-module imports: which modules each module imports. */
function moduleGraph(sources: string[]): Map<string, Set<string>> {
    const graph = new Map<string, Set<string>>();
    for (const file of sources) {
        const from = owner(file);
        if (!from.startsWith("modules/")) continue;
        for (const spec of specifiers(file)) {
            const target = spec.startsWith(".")
                ? owner(path.posix.join(path.posix.dirname(file), spec))
                : owner(spec);
            if (!target.startsWith("modules/") || target === from) continue;
            if (!graph.has(from)) graph.set(from, new Set());
            graph.get(from)!.add(target);
        }
    }
    return graph;
}

/** One cycle of the graph, as a path that returns to its start; null if none. */
function findCycle(graph: Map<string, Set<string>>): string[] | null {
    const done = new Set<string>();
    const visit = (node: string, trail: string[]): string[] | null => {
        if (trail.includes(node))
            return [...trail.slice(trail.indexOf(node)), node];
        if (done.has(node)) return null;
        for (const next of graph.get(node) ?? []) {
            const cycle = visit(next, [...trail, node]);
            if (cycle) return cycle;
        }
        done.add(node);
        return null;
    };
    for (const node of graph.keys()) {
        const cycle = visit(node, []);
        if (cycle) return cycle;
    }
    return null;
}

describe("src layout", () => {
    it("puts every file in common/, ui-kit/, app/ or a module layer", () => {
        const all = files(SRC);
        expect(all).toContain("main.ts");
        expect(all.filter((file) => !PLACE.test(file))).toEqual([]);
    });

    it("keeps relative imports inside their own folder", () => {
        const leaving = files(SRC)
            .filter((file) => /\.tsx?$/.test(file))
            .flatMap((file) =>
                specifiers(file)
                    .filter((spec) => spec.startsWith("."))
                    .filter(
                        (spec) =>
                            owner(
                                path.posix.join(path.posix.dirname(file), spec),
                            ) !== owner(file),
                    )
                    .map((spec) => `${file} → ${spec}`),
            );
        expect(leaving).toEqual([]);
    });

    it("has no cycle between modules", () => {
        const graph = moduleGraph(files(SRC).filter((f) => /\.tsx?$/.test(f)));
        // The check sees the imports it should: connection opens the store.
        expect(graph.get("modules/connection")).toContain("modules/store");
        expect(findCycle(graph)).toBeNull();
    });

    it("finds a cycle when there is one", () => {
        const graph = new Map([
            ["modules/a", new Set(["modules/b"])],
            ["modules/b", new Set(["modules/c"])],
            ["modules/c", new Set(["modules/a"])],
        ]);
        expect(findCycle(graph)).toEqual([
            "modules/a",
            "modules/b",
            "modules/c",
            "modules/a",
        ]);
    });
});
