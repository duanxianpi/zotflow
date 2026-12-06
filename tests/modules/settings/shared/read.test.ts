import { test, expect } from "vitest";

import { readSlice } from "modules/settings/shared/read";
import { defineSlice } from "modules/settings/shared/slice";

type Mode = "a" | "b";
const slice = defineSlice<{
    apikey: string;
    storage: string;
    size: number;
    mode: Mode;
}>("t", {
    apikey: { area: "secret", default: "" },
    storage: { area: "device", default: "" },
    size: { area: "shared", default: 500 },
    mode: {
        area: "shared",
        default: "a",
        valid: (v): v is Mode => v === "a" || v === "b",
    },
});

test("stored values where usable, defaults where missing", () => {
    const { values, unusable } = readSlice(slice, {
        shared: { size: 100 },
        device: { storage: "/z" },
        secret: (id) => (id === "apikey" ? "KEY" : null),
    });
    expect(values).toEqual({
        apikey: "KEY",
        storage: "/z",
        size: 100,
        mode: "a",
    });
    expect(unusable).toEqual([]);
});

test("an unusable stored value falls back to the default and is reported", () => {
    const { values, unusable } = readSlice(slice, {
        shared: { size: "big", mode: "c" },
        device: {},
        secret: () => "",
    });
    expect(values).toEqual({ apikey: "", storage: "", size: 500, mode: "a" });
    expect(unusable).toEqual(["size", "mode"]);
});

test("a setting reads only its own area", () => {
    const { values } = readSlice(slice, {
        shared: { storage: "/shared", apikey: "plain" },
        device: { size: 1 },
        secret: () => null,
    });
    expect(values).toEqual({ apikey: "", storage: "", size: 500, mode: "a" });
});
