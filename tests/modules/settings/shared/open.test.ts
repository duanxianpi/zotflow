import { describe, test, expect } from "vitest";

import { parseDataFile, parseDeviceFile } from "modules/settings/shared/files";
import { planOpen } from "modules/settings/shared/open";
import { defineSlice, indexKeys } from "modules/settings/shared/slice";

const slice = defineSlice<{ apikey: string; storage: string; sort: string }>(
    "test",
    {
        apikey: { area: "secret", default: "" },
        storage: { area: "device", default: "" },
        sort: { area: "shared", default: "asc" },
    },
);
const index = indexKeys([slice]);
const noSecrets = () => null;
const noDevice = parseDeviceFile(null);

describe("upgrading from a 1.x data.json", () => {
    const data = parseDataFile({
        settings: { apikey: "KEY", storage: "/zotero", sort: "desc", other: 1 },
        viewStates: {},
    });

    test("copies device keys, moves the secret, rewrites data.json at the current version", () => {
        const plan = planOpen(data, noDevice, noSecrets, index);
        expect(plan.copiedDeviceKeys).toEqual(["storage"]);
        expect(plan.deviceValues).toEqual({ storage: "/zotero" });
        expect(plan.saveDevice).toBe(true);
        expect(plan.secrets).toEqual([["apikey", "KEY"]]);
        expect(plan.data).toMatchObject({
            version: 2,
            // The device key stays for devices not upgraded yet; the secret goes.
            settings: { storage: "/zotero", sort: "desc", other: 1 },
            rest: { viewStates: {} },
        });
        expect(plan.data?.settings).not.toHaveProperty("apikey");
        expect(plan.deviceReset).toBe(false);
    });

    test("keeps a secret SecretStorage already has, and still strips it from data.json", () => {
        const plan = planOpen(
            data,
            noDevice,
            (id) => (id === "apikey" ? "NEWER" : null),
            index,
        );
        expect(plan.secrets).toEqual([]);
        expect(plan.data?.settings).not.toHaveProperty("apikey");
    });

    test("does not overwrite a device value this device already has", () => {
        const device = parseDeviceFile({
            version: 1,
            values: { storage: "/mine" },
        });
        const plan = planOpen(data, device, noSecrets, index);
        expect(plan.deviceValues).toEqual({ storage: "/mine" });
        expect(plan.copiedDeviceKeys).toEqual([]);
        expect(plan.saveDevice).toBe(false);
    });
});

describe("a current data.json", () => {
    const data = parseDataFile({
        version: 2,
        settings: { storage: "/stale", sort: "desc" },
    });

    test("with the device entry: nothing to do", () => {
        const device = parseDeviceFile({ version: 1, values: {} });
        expect(planOpen(data, device, noSecrets, index)).toEqual({
            data: undefined,
            deviceValues: {},
            saveDevice: false,
            secrets: [],
            copiedDeviceKeys: [],
            deviceReset: false,
        });
    });

    test("without it: a reset; device keys start from their defaults", () => {
        const plan = planOpen(data, noDevice, noSecrets, index);
        expect(plan.deviceReset).toBe(true);
        expect(plan.deviceValues).toEqual({});
        expect(plan.saveDevice).toBe(true);
        expect(plan.data).toBeUndefined();
    });

    test("without it, and no slice has device keys: no reset to announce", () => {
        const shared = indexKeys([
            defineSlice<{ sort: string }>("s", {
                sort: { area: "shared", default: "" },
            }),
        ]);
        expect(planOpen(data, noDevice, noSecrets, shared).deviceReset).toBe(
            false,
        );
    });

    test("that holds a secret (written by an older version): strips it", () => {
        const withSecret = parseDataFile({
            version: 2,
            settings: { apikey: "K" },
        });
        const device = parseDeviceFile({ version: 1, values: {} });
        const plan = planOpen(withSecret, device, noSecrets, index);
        expect(plan.secrets).toEqual([["apikey", "K"]]);
        expect(plan.data?.settings).toEqual({});
    });
});

test("a fresh install writes the device marker and nothing else", () => {
    const plan = planOpen(parseDataFile(null), noDevice, noSecrets, index);
    expect(plan).toMatchObject({
        data: undefined,
        saveDevice: true,
        deviceReset: false,
        secrets: [],
    });
});
