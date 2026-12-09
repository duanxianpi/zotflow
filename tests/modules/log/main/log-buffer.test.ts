import { afterEach, describe, expect, it, vi } from "vitest";

import { LogBuffer } from "modules/log/main/log-buffer";

afterEach(() => {
    vi.restoreAllMocks();
});

describe("LogBuffer", () => {
    it("keeps entries newest first, up to its limit", () => {
        const buffer = new LogBuffer(2);

        buffer.log("info", "one", "A");
        buffer.log("debug", "two", "B", { n: 2 });
        buffer.log("warn", "three", "C");

        expect(
            buffer.getEntries().map(({ level, message, context, details }) => ({
                level,
                message,
                context,
                details,
            })),
        ).toEqual([
            {
                level: "warn",
                message: "three",
                context: "C",
                details: undefined,
            },
            { level: "debug", message: "two", context: "B", details: { n: 2 } },
        ]);
        expect(new Set(buffer.getEntries().map((e) => e.id)).size).toBe(2);
    });

    it("mirrors errors, and only errors, to the console", () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        const buffer = new LogBuffer();
        const cause = new Error("x");

        buffer.log("warn", "careful", "Sync");
        buffer.log("error", "failed", "Sync", cause);
        buffer.log("error", "bare", "Vault");

        expect(error.mock.calls).toEqual([
            ["[ZotFlow:Sync]", "failed", cause],
            ["[ZotFlow:Vault]", "bare"],
        ]);
    });

    it("tells who listens, with a new list for every change", () => {
        const buffer = new LogBuffer();
        const seen: number[] = [];
        const stop = buffer.subscribe(() =>
            seen.push(buffer.getEntries().length),
        );
        const before = buffer.getEntries();
        expect(buffer.getEntries()).toBe(before);

        buffer.log("info", "one", "A");
        expect(buffer.getEntries()).not.toBe(before);
        buffer.clear();
        stop();
        buffer.log("info", "two", "A");

        expect(seen).toEqual([1, 0]);
    });

    it("clears", () => {
        const buffer = new LogBuffer();
        buffer.log("info", "x", "A");
        buffer.clear();
        expect(buffer.getEntries()).toEqual([]);
    });
});
