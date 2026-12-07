/**
 * SettingsStore over in-memory stores: what goes where, upgrades from 1.x,
 * resets, unusable values, watch and reload.
 */
import { describe, test, expect, vi } from "vitest";

import {
    DEVICE_RESET_MESSAGE,
    SettingsStore,
} from "modules/settings/main/store";
import { DEVICE_STORAGE_KEY } from "modules/settings/core/files";
import { defineSlice } from "modules/settings/core/slice";

import type { SettingsBackends } from "modules/settings/main/store";

type Mode = "a" | "b";
const connection = defineSlice<{
    apikey: string;
    storagePath: string;
    mode: Mode;
}>("connection", {
    apikey: { area: "secret", default: "" },
    storagePath: { area: "device", default: "" },
    mode: {
        area: "shared",
        default: "a",
        valid: (v): v is Mode => v === "a" || v === "b",
    },
});
const tree = defineSlice<{ sort: string; size: number }>("tree", {
    sort: { area: "shared", default: "asc" },
    size: { area: "shared", default: 10 },
});
const SLICES = [connection, tree];

/** The three stores in memory, with the device entry under its real key. */
function memory(
    data: unknown = null,
    device: unknown = null,
    secrets: Record<string, string> = {},
) {
    const state = {
        data,
        local: new Map<string, unknown>(
            device === null ? [] : [[DEVICE_STORAGE_KEY, device]],
        ),
        secrets: new Map(Object.entries(secrets)),
        dataSaves: 0,
    };
    const backends: SettingsBackends = {
        data: {
            load: async () => structuredClone(state.data),
            save: async (d) => {
                state.data = structuredClone(d);
                state.dataSaves += 1;
            },
        },
        device: {
            load: () =>
                structuredClone(state.local.get(DEVICE_STORAGE_KEY) ?? null),
            save: (d) =>
                state.local.set(DEVICE_STORAGE_KEY, structuredClone(d)),
        },
        secrets: {
            get: (id) => state.secrets.get(id) ?? null,
            set: (id, v) => state.secrets.set(id, v),
        },
    };
    return { state, backends };
}

function open(backends: SettingsBackends) {
    const log = { log: vi.fn() };
    const notify = { notify: vi.fn() };
    return SettingsStore.open({ backends, slices: SLICES, log, notify }).then(
        (store) => ({ store, log, notify }),
    );
}

describe("a fresh install", () => {
    test("reads defaults, writes only the device marker", async () => {
        const { state, backends } = memory();
        const { store, notify } = await open(backends);
        expect(store.get(connection)).toEqual({
            apikey: "",
            storagePath: "",
            mode: "a",
        });
        expect(state.data).toBeNull();
        expect(state.local.get(DEVICE_STORAGE_KEY)).toEqual({
            version: 1,
            values: {},
        });
        expect(notify.notify).not.toHaveBeenCalled();
    });

    test("each value goes to its own store", async () => {
        const { state, backends } = memory();
        const { store } = await open(backends);
        await store.update(connection, {
            apikey: "KEY",
            storagePath: "/z",
            mode: "b",
        });
        expect(state.secrets.get("apikey")).toBe("KEY");
        expect(state.local.get(DEVICE_STORAGE_KEY)).toEqual({
            version: 1,
            values: { storagePath: "/z" },
        });
        expect(state.data).toEqual({ version: 2, settings: { mode: "b" } });
        expect(store.get(connection)).toEqual({
            apikey: "KEY",
            storagePath: "/z",
            mode: "b",
        });
    });
});

describe("upgrading from 1.x", () => {
    const legacy = {
        settings: {
            apikey: "KEY",
            storagePath: "/z",
            mode: "b",
            sort: "desc",
            notMovedYet: 7,
        },
        customThemes: [{ id: "t" }],
        viewStates: { "a.pdf": {} },
    };

    test("moves the secret, copies device keys, keeps everything else", async () => {
        const { state, backends } = memory(legacy);
        const { store, notify } = await open(backends);
        expect(state.secrets.get("apikey")).toBe("KEY");
        expect(state.local.get(DEVICE_STORAGE_KEY)).toEqual({
            version: 1,
            values: { storagePath: "/z" },
        });
        expect(state.data).toEqual({
            version: 2,
            settings: {
                storagePath: "/z",
                mode: "b",
                sort: "desc",
                notMovedYet: 7,
            },
            customThemes: [{ id: "t" }],
            viewStates: { "a.pdf": {} },
        });
        expect(store.get(connection)).toEqual({
            apikey: "KEY",
            storagePath: "/z",
            mode: "b",
        });
        expect(notify.notify).not.toHaveBeenCalled();
    });

    test("a later write keeps the keys no slice declares", async () => {
        const { state, backends } = memory(legacy);
        const { store } = await open(backends);
        await store.update(tree, { sort: "asc" });
        expect(state.data).toMatchObject({
            settings: { notMovedYet: 7, sort: "asc" },
            viewStates: { "a.pdf": {} },
        });
    });
});

test("a missing device entry next to a current data.json is announced as a reset", async () => {
    const { backends } = memory({
        version: 2,
        settings: { storagePath: "/stale" },
    });
    const { store, notify } = await open(backends);
    expect(notify.notify).toHaveBeenCalledWith("warning", DEVICE_RESET_MESSAGE);
    expect(store.get(connection).storagePath).toBe("");
});

describe("an unusable stored value", () => {
    test("reads as the default, is logged once, and stays stored until written", async () => {
        const { state, backends } = memory(
            { version: 2, settings: { mode: "zzz", size: "big" } },
            { version: 1, values: {} },
        );
        const { store, log } = await open(backends);
        expect(store.get(connection).mode).toBe("a");
        expect(store.get(tree).size).toBe(10);
        store.get(tree);
        const warnings = log.log.mock.calls.filter(
            ([level]) => level === "warn",
        );
        expect(warnings).toHaveLength(2);
        await store.update(tree, { sort: "desc" });
        expect(state.data).toMatchObject({
            settings: { mode: "zzz", size: "big", sort: "desc" },
        });
        await store.update(tree, { size: 3 });
        expect(store.get(tree).size).toBe(3);
    });

    test("a write the slice would not accept rejects and writes nothing", async () => {
        const { state, backends } = memory();
        const { store } = await open(backends);
        await expect(
            store.update(connection, { mode: "c" as Mode, storagePath: "/z" }),
        ).rejects.toThrow(/Invalid value/);
        await expect(
            store.update(tree, { mode: "a" } as never),
        ).rejects.toThrow(/not in slice tree/);
        expect(state.dataSaves).toBe(0);
        expect(store.get(connection).storagePath).toBe("");
    });
});

describe("watch", () => {
    test("fires only when the selected value changes", async () => {
        const { backends } = memory();
        const { store } = await open(backends);
        const seen: unknown[] = [];
        store.watch(
            connection,
            (v) => ({ mode: v.mode }),
            (value) => seen.push(value),
        );
        await store.update(tree, { sort: "desc" });
        await store.update(connection, { mode: "a" });
        await store.update(connection, { mode: "b" });
        expect(seen).toEqual([{ mode: "b" }]);
    });

    test("fires after data.json changed outside, and stops when disposed", async () => {
        const { state, backends } = memory(
            { version: 2, settings: {} },
            { version: 1, values: {} },
        );
        const { store } = await open(backends);
        const seen: string[] = [];
        const watching = store.watch(
            tree,
            (v) => v.sort,
            (sort) => seen.push(sort),
        );
        state.data = { version: 2, settings: { sort: "desc" } };
        await store.reload();
        watching.dispose();
        state.data = { version: 2, settings: { sort: "asc" } };
        await store.reload();
        expect(seen).toEqual(["desc"]);
    });

    test("a failing watcher is logged and does not stop the others", async () => {
        const { backends } = memory();
        const { store, log } = await open(backends);
        const other = vi.fn();
        store.watch(
            tree,
            (v) => v.sort,
            () => {
                throw new Error("boom");
            },
        );
        store.watch(tree, (v) => v.sort, other);
        await store.update(tree, { sort: "desc" });
        expect(other).toHaveBeenCalledWith("desc");
        expect(log.log).toHaveBeenCalledWith(
            "error",
            expect.stringContaining("tree"),
            "Settings",
            expect.any(Error),
        );
    });
});

test("a reload that finds an old version's secret in data.json moves it again", async () => {
    const { state, backends } = memory(
        { version: 2, settings: {} },
        { version: 1, values: {} },
    );
    const { store } = await open(backends);
    state.data = { settings: { apikey: "FROM-OLD-DEVICE", sort: "desc" } };
    await store.reload();
    expect(state.secrets.get("apikey")).toBe("FROM-OLD-DEVICE");
    expect(state.data).toEqual({ version: 2, settings: { sort: "desc" } });
    expect(store.get(tree).sort).toBe("desc");
});

test("writes run one at a time, in order", async () => {
    const { state, backends } = memory();
    const { store } = await open(backends);
    await Promise.all([
        store.update(tree, { size: 1 }),
        store.update(tree, { size: 2 }),
        store.update(tree, { sort: "x" }),
    ]);
    expect(state.data).toEqual({
        version: 2,
        settings: { size: 2, sort: "x" },
    });
});

test("a slice missing from the list is a programming error", async () => {
    const { backends } = memory();
    const { store } = await open(backends);
    const stray = defineSlice<{ z: string }>("stray", {
        z: { area: "shared", default: "" },
    });
    expect(() => store.get(stray)).toThrow(/stray is not in SETTINGS_SLICES/);
});

test("keys by name, for the settings tab", async () => {
    const { state, backends } = memory();
    const { store } = await open(backends);
    await store.writeKey("sort", "desc");
    expect(store.readKey("sort")).toBe("desc");
    expect(store.readKey("nope")).toBeUndefined();
    await expect(store.writeKey("nope", 1)).rejects.toThrow(/Unknown setting/);
    expect(state.data).toEqual({ version: 2, settings: { sort: "desc" } });
});

describe("a store that fails", () => {
    test("the values are what was stored, and watchers hear of it (B6)", async () => {
        const { state, backends } = memory();
        const { store } = await open(backends);
        backends.device.save = () => {
            throw new Error("quota exceeded");
        };
        const seen = vi.fn();
        store.watch(connection, (v) => v.apikey, seen);

        await expect(
            store.update(connection, {
                apikey: "NEW",
                storagePath: "/z",
                mode: "b",
            }),
        ).rejects.toThrow("quota exceeded");

        expect(state.secrets.get("apikey")).toBe("NEW");
        expect(store.get(connection)).toEqual({
            apikey: "NEW",
            storagePath: "",
            mode: "a",
        });
        expect(seen).toHaveBeenCalledWith("NEW");
        // The next write is not held up.
        await store.update(tree, { size: 3 });
        expect(state.data).toEqual({ version: 2, settings: { size: 3 } });
    });

    test.each([null, undefined, ""])(
        "a reload that reads %j keeps the settings (B7)",
        async (nothing) => {
            const { state, backends } = memory(
                {
                    version: 2,
                    settings: { sort: "desc", unknown: 1 },
                    viewStates: { a: 1 },
                },
                { version: 1, values: {} },
            );
            const { store, log } = await open(backends);
            state.data = nothing;
            await store.reload();

            expect(store.get(tree).sort).toBe("desc");
            expect(log.log).toHaveBeenCalledWith(
                "warn",
                expect.stringContaining("data.json"),
                "Settings",
            );
            await store.update(tree, { size: 3 });
            expect(state.data).toEqual({
                version: 2,
                settings: { sort: "desc", unknown: 1, size: 3 },
                viewStates: { a: 1 },
            });
        },
    );
});
