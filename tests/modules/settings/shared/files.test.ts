import { describe, test, expect } from "vitest";

import {
    DATA_VERSION,
    nextDataFile,
    parseDataFile,
    parseDeviceFile,
    serializeDataFile,
    serializeDeviceFile,
} from "modules/settings/shared/files";

describe("parseDataFile", () => {
    test("nothing stored", () => {
        expect(parseDataFile(null)).toEqual({
            existed: false,
            version: 0,
            settings: {},
            rest: {},
        });
    });

    test("the flat 1.x format is the settings object itself", () => {
        expect(parseDataFile({ zoteroapikey: "k", useCache: true })).toEqual({
            existed: true,
            version: 1,
            settings: { zoteroapikey: "k", useCache: true },
            rest: {},
        });
    });

    test("the nested 1.x format keeps its other keys", () => {
        const raw = {
            settings: { a: 1 },
            customThemes: [{ id: "t" }],
            viewStates: { p: {} },
        };
        expect(parseDataFile(raw)).toEqual({
            existed: true,
            version: 1,
            settings: { a: 1 },
            rest: { customThemes: [{ id: "t" }], viewStates: { p: {} } },
        });
    });

    test("the current format", () => {
        expect(
            parseDataFile({ version: 2, settings: { a: 1 }, x: true }),
        ).toMatchObject({
            version: 2,
            settings: { a: 1 },
            rest: { x: true },
        });
    });
});

describe("nextDataFile", () => {
    test("writes the patch over what is stored, keeps the rest, drops secrets", () => {
        const file = parseDataFile({
            settings: { a: 1, unknown: "kept", apikey: "secret" },
            customThemes: [],
        });
        const next = nextDataFile(file, { a: 2, b: true }, new Set(["apikey"]));
        expect(serializeDataFile(next)).toEqual({
            version: DATA_VERSION,
            settings: { a: 2, unknown: "kept", b: true },
            customThemes: [],
        });
        // The file read is left alone.
        expect(file.settings).toEqual({
            a: 1,
            unknown: "kept",
            apikey: "secret",
        });
    });
});

describe("device entry", () => {
    test("round trip", () => {
        expect(parseDeviceFile(serializeDeviceFile({ a: 1 }))).toEqual({
            existed: true,
            values: { a: 1 },
        });
    });

    test.each([null, "x", { version: 1 }, { values: [] }])(
        "%j is no entry",
        (raw) => {
            expect(parseDeviceFile(raw)).toEqual({
                existed: false,
                values: {},
            });
        },
    );
});
