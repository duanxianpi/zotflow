import { afterEach, describe, expect, it, vi } from "vitest";

import { LogBuffer } from "app/main/log-buffer";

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
            buffer.entries.map(({ level, message, context, details }) => ({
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
        expect(new Set(buffer.entries.map((e) => e.id)).size).toBe(2);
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

    it("clears", () => {
        const buffer = new LogBuffer();
        buffer.log("info", "x", "A");
        buffer.clear();
        expect(buffer.entries).toEqual([]);
    });
});
