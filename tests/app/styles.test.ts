/**
 * styles.css is built from one stylesheet per owner (AGENTS.md, "Styles").
 * Each rule has one place, every class has a user, and every class a
 * component uses has a rule.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(import.meta.dirname, "../../src");
const INDEX = "app/main/styles.css";

/**
 * What a module's classes start with after `zotflow-`. Not listed: the
 * module's name. These names are older than the modules.
 */
const PREFIXES: Record<string, string[]> = {
    activity: ["ac"],
    convert: ["span-link"],
    sync: ["sync", "conflict"],
};

function files(pattern: RegExp): string[] {
    return fs
        .readdirSync(SRC, { recursive: true, encoding: "utf8" })
        .map((file) => file.split(path.sep).join("/"))
        .filter((file) => pattern.test(file))
        .sort();
}

const read = (file: string) => fs.readFileSync(path.join(SRC, file), "utf8");
const css = (file: string) => read(file).replace(/\/\*[\s\S]*?\*\//g, "");

/** `modules/sync`, `ui-kit` or `app`. */
const owner = (file: string) =>
    /^modules\/[^/]+|^[^/]+/.exec(file)?.[0] ?? file;

const sheets = files(/\.css$/).filter((file) => file !== INDEX);
const code = files(/\.tsx?$/);

/** The classes a stylesheet has rules for. */
function defined(file: string): Set<string> {
    return new Set(
        [...css(file).matchAll(/\.((?:mod-)?zotflow-[\w-]+)/g)].map(
            (match) => match[1]!,
        ),
    );
}

/** Every `zotflow-…` a source file names; `zotflow-a-` for `zotflow-a-${b}`. */
function named(file: string): string[] {
    return [...read(file).matchAll(/(?<![\w-])(?:mod-)?zotflow-[\w-]*/g)].map(
        (match) => match[0],
    );
}

const names = (name: string, cls: string) =>
    name === cls || (name.endsWith("-") && cls.startsWith(name));

const classes = sheets.flatMap((file) =>
    [...defined(file)].map((cls) => ({ cls, file, owner: owner(file) })),
);

describe("styles", () => {
    it("imports every stylesheet once, and has nothing else in the index", () => {
        const imports = [...css(INDEX).matchAll(/@import "([^"]+)";/g)].map(
            (match) => path.posix.join(path.posix.dirname(INDEX), match[1]!),
        );
        expect(imports.sort()).toEqual(sheets);
        expect(
            css(INDEX)
                .replace(/@import "[^"]+";/g, "")
                .trim(),
        ).toBe("");
    });

    it("names a module's classes after the module", () => {
        const wrong = classes.filter(({ cls, owner }) => {
            const name = /^modules\/(.+)$/.exec(owner)?.[1];
            if (name === undefined) return false;
            return !(PREFIXES[name] ?? [name]).some((prefix) =>
                new RegExp(`^(?:mod-)?zotflow-${prefix}(?:-|$)`).test(cls),
            );
        });
        expect(wrong).toEqual([]);
    });

    it("keeps a class in one stylesheet", () => {
        const twice = classes.filter(({ cls, file }) =>
            classes.some((other) => other.cls === cls && other.file !== file),
        );
        expect(twice).toEqual([]);
    });

    it("has no class that its owner does not use", () => {
        const unused = classes.filter(
            ({ cls, owner: own }) =>
                !code
                    // Anyone may use what ui-kit offers.
                    .filter((file) => own === "ui-kit" || owner(file) === own)
                    .some((file) => named(file).some((n) => names(n, cls))),
        );
        expect(unused).toEqual([]);
    });

    it("has a rule for every class in the interface: the module's own or ui-kit's", () => {
        const missing = code
            .filter((file) => /^ui-kit\/|^app\/main\/|\/main\/ui\//.test(file))
            .flatMap((file) =>
                named(file)
                    .filter(
                        (name) =>
                            !classes.some(
                                (c) =>
                                    (c.owner === owner(file) ||
                                        c.owner === "ui-kit") &&
                                    names(name, c.cls),
                            ),
                    )
                    .map((name) => `${file}: ${name}`),
            );
        expect(missing).toEqual([]);
    });

    it("has a window at the same size in CSS and in code", () => {
        const query = /const WINDOW = "([^"]+)"/.exec(
            read("ui-kit/PageModal.ts"),
        )?.[1];
        const queries = [
            ...css("ui-kit/surface.css").matchAll(
                /@media ([^{]*width[^{]*) \{/g,
            ),
        ].map((match) => match[1]);
        expect(new Set(queries)).toEqual(new Set([query]));
    });

    it("lays modules out by their container, not by device or window", () => {
        const byDevice = sheets
            .filter((file) => file.startsWith("modules/"))
            .filter((file) =>
                /\.is-(?:phone|tablet|mobile)\b|@media[^{]*(?:width|height|orientation)/.test(
                    css(file),
                ),
            );
        expect(byDevice).toEqual([]);
    });
});
