import { describe, test, expect } from "vitest";

import {
    defineSlice,
    indexKeys,
    isUsable,
    sameValue,
} from "modules/settings/shared/slice";

import type { AnySettingDef } from "modules/settings/shared/slice";

const def = (value: unknown, valid?: (v: unknown) => boolean): AnySettingDef =>
    ({ area: "shared", default: value, valid }) as AnySettingDef;

describe("isUsable", () => {
    test.each([
        ["string", "", "x", true],
        ["string", "", 1, false],
        ["number", 0, 3.5, true],
        ["number", 0, "3", false],
        ["number", 0, Number.NaN, false],
        ["number", 0, Infinity, false],
        ["boolean", false, true, true],
        ["boolean", false, "true", false],
        ["array", [], ["a"], true],
        ["array", [], {}, false],
        ["object", {}, { a: 1 }, true],
        ["object", {}, [], false],
        ["object", {}, null, false],
    ])(
        "a %s setting with stored %j → usable %s",
        (_, fallback, stored, expected) => {
            expect(isUsable(def(fallback), stored)).toBe(expected);
        },
    );

    test("a setting's own check replaces the kind check", () => {
        const mode = def("a", (v) => v === "a" || v === "b");
        expect(isUsable(mode, "b")).toBe(true);
        expect(isUsable(mode, "c")).toBe(false);
    });
});

describe("sameValue", () => {
    test.each([
        [1, 1, true],
        ["a", "b", false],
        [[1, [2]], [1, [2]], true],
        [[1, 2], [2, 1], false],
        [{ a: 1, b: { c: [1] } }, { b: { c: [1] }, a: 1 }, true],
        [{ a: 1 }, { a: 1, b: undefined }, false],
        [{ a: 1 }, [1], false],
        [null, {}, false],
    ])("%j vs %j → %s", (a, b, expected) => {
        expect(sameValue(a, b)).toBe(expected);
    });
});

describe("indexKeys", () => {
    test("indexes every key of every slice", () => {
        const a = defineSlice<{ x: string }>("a", {
            x: { area: "secret", default: "" },
        });
        const b = defineSlice<{ y: number }>("b", {
            y: { area: "device", default: 1 },
        });
        const index = indexKeys([a, b]);
        expect([...index.keys()]).toEqual(["x", "y"]);
        expect(index.get("y")).toMatchObject({ sliceId: "b", area: "device" });
    });

    test("a key declared twice throws", () => {
        const a = defineSlice<{ x: string }>("a", {
            x: { area: "shared", default: "" },
        });
        const b = defineSlice<{ x: string }>("b", {
            x: { area: "device", default: "" },
        });
        expect(() => indexKeys([a, b])).toThrow(/declared by both a and b/);
    });
});
