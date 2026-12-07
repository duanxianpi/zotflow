import { describe, expect, it } from "vitest";

import {
    ZotFlowError,
    ZotFlowErrorCode,
    cloneableDetails,
    deserializeZotFlowError,
    errorMessage,
    serializeZotFlowError,
} from "common/error";

describe("ZotFlowError", () => {
    it("is an Error with a code, context and data", () => {
        const error = new ZotFlowError(
            ZotFlowErrorCode.TIMEOUT,
            "Net",
            "too slow",
            { ms: 5 },
        );
        expect(error).toBeInstanceOf(Error);
        expect(error).toBeInstanceOf(ZotFlowError);
        expect(error.name).toBe("ZotFlowError");
        expect(error).toMatchObject({
            code: ZotFlowErrorCode.TIMEOUT,
            context: "Net",
            message: "too slow",
            data: { ms: 5 },
        });
    });

    it("recognises anything carrying a known code", () => {
        expect(ZotFlowError.isZotFlowError({ code: "TIMEOUT" })).toBe(true);
        expect(ZotFlowError.isZotFlowError({ code: "ENOENT" })).toBe(false);
        expect(ZotFlowError.isZotFlowError(new Error("x"))).toBe(false);
        expect(ZotFlowError.isZotFlowError(null)).toBe(false);
    });

    it("wraps a foreign error, keeping it as the cause", () => {
        const cause = new TypeError("bad");
        const wrapped = ZotFlowError.wrap(
            cause,
            ZotFlowErrorCode.PARSE_ERROR,
            "Parser",
            "Could not parse",
            { line: 3 },
        );
        expect(wrapped.message).toBe("Could not parse: bad");
        expect(wrapped.data).toEqual({ cause, line: 3 });
    });

    it("leaves a ZotFlowError as it is when wrapping", () => {
        const inner = new ZotFlowError(ZotFlowErrorCode.UNKNOWN, "A", "a");
        expect(
            ZotFlowError.wrap(inner, ZotFlowErrorCode.TIMEOUT, "B", "b"),
        ).toBe(inner);
    });
});

describe("errorMessage", () => {
    it("reads an Error's message and prints anything else", () => {
        expect(errorMessage(new Error("m"))).toBe("m");
        expect(errorMessage("text")).toBe("text");
        expect(errorMessage(42)).toBe("42");
    });
});

describe("ZotFlowError codec", () => {
    it("round-trips code, context, message, data and stack", () => {
        const error = new ZotFlowError(
            ZotFlowErrorCode.FILE_WRITE_FAILED,
            "Vault",
            "Could not write",
            { path: "a.md" },
        );
        const back = deserializeZotFlowError(
            structuredClone(serializeZotFlowError(error)),
        );
        expect(back).toBeInstanceOf(ZotFlowError);
        expect(back).toMatchObject({
            code: ZotFlowErrorCode.FILE_WRITE_FAILED,
            context: "Vault",
            message: "Could not write",
            data: { path: "a.md" },
        });
        expect(back.stack).toBe(error.stack);
    });

    it("reduces data to values a structured clone accepts", () => {
        const cyclic: Record<string, unknown> = {};
        cyclic.self = cyclic;
        const error = new ZotFlowError(ZotFlowErrorCode.UNKNOWN, "Test", "x", {
            cause: new TypeError("inner"),
            nested: new ZotFlowError(ZotFlowErrorCode.TIMEOUT, "In", "late"),
            fn: function named() {},
            when: new Date(0),
            big: 10n,
            cyclic,
            list: [1, "two", null],
        });

        const serialized = serializeZotFlowError(error);

        expect(() => structuredClone(serialized)).not.toThrow();
        expect(serialized.data).toMatchObject({
            cause: { name: "TypeError", message: "inner" },
            nested: { code: ZotFlowErrorCode.TIMEOUT, message: "late" },
            fn: "[function named]",
            when: "[Date]",
            big: "10",
            list: [1, "two", null],
        });
    });
});

describe("cloneableDetails (D6)", () => {
    it("leaves what can be cloned as it is", () => {
        const details = { when: new Date(0), deep: { a: { b: { c: 1 } } } };
        expect(cloneableDetails(details)).toEqual(details);
        expect(cloneableDetails(undefined)).toBeUndefined();
    });

    it("turns the rest into text, and drops what throws", () => {
        const details = {
            n: 1,
            fn: function named() {},
            get broken() {
                throw new Error("no");
            },
        };
        const out = cloneableDetails(details);
        expect(out).toEqual({ n: 1, fn: "[function named]" });
        expect(() => structuredClone(out)).not.toThrow();
    });
});
