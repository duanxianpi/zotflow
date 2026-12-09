import { describe, expect, it } from "vitest";

import { ZotFlowError, ZotFlowErrorCode } from "common/error";
import {
    detailsText,
    entryText,
    filterLog,
    groupByDay,
} from "modules/log/main/ui/log-text";

import type { LogEntry } from "modules/log/main/log-buffer";

const NOON = new Date(2026, 11, 8, 12, 0, 5).getTime();

function entry(over: Partial<LogEntry> = {}): LogEntry {
    return {
        id: "1",
        timestamp: NOON,
        level: "info",
        message: "Synced My Library",
        context: "Sync",
        ...over,
    };
}

describe("filterLog", () => {
    const all = [
        entry({ id: "info" }),
        entry({ id: "warn", level: "warn", message: "Zotero asks to wait" }),
        entry({ id: "error", level: "error", context: "Conflicts" }),
        entry({ id: "debug", level: "debug" }),
    ];
    const ids = (problems: boolean, search: string) =>
        filterLog(all, { problems, search }).map(({ id }) => id);

    it("keeps warnings and errors as problems", () => {
        expect(ids(false, "")).toEqual(["info", "warn", "error", "debug"]);
        expect(ids(true, "")).toEqual(["warn", "error"]);
    });

    it("searches message and source, whatever the case", () => {
        expect(ids(false, " ZOTERO ")).toEqual(["warn"]);
        expect(ids(false, "conflicts")).toEqual(["error"]);
        expect(ids(true, "library")).toEqual(["error"]);
    });
});

describe("groupByDay", () => {
    it("names each day once, newest first", () => {
        const hours = (n: number) => entry({ timestamp: NOON - n * 3_600_000 });
        expect(
            groupByDay([hours(0), hours(1), hours(13), hours(80)], NOON).map(
                ({ day, entries }) => [day, entries.length],
            ),
        ).toEqual([
            ["Today", 2],
            ["Yesterday", 1],
            ["Dec 5", 1],
        ]);
    });
});

describe("detailsText", () => {
    it("has nothing to say without details", () => {
        expect(detailsText(undefined)).toBe("");
        expect(detailsText(null)).toBe("");
    });

    it("names an error once, whether or not its stack does", () => {
        const error = new TypeError("x is not a function");
        error.stack = "TypeError: x is not a function\n    at run (main.js:1)";
        expect(detailsText(error)).toBe(
            "TypeError: x is not a function\n    at run (main.js:1)",
        );
        // As iOS writes it.
        error.stack = "run@main.js:1";
        expect(detailsText(error)).toBe(
            "TypeError: x is not a function\nrun@main.js:1",
        );
    });

    it("shows a ZotFlowError's code and data, with the error inside", () => {
        const error = new ZotFlowError(
            ZotFlowErrorCode.NETWORK_ERROR,
            "WebBackend",
            "No answer",
            { cause: new Error("offline") },
        );
        error.stack = "";
        expect(detailsText(error)).toBe(
            'ZotFlowError (NETWORK_ERROR): No answer\n{\n  "cause": "Error: offline"\n}',
        );
    });

    it("never fails on what JSON refuses", () => {
        const loop: Record<string, unknown> = {};
        loop.self = loop;
        expect(detailsText(loop)).toBe("[object Object]");
    });
});

describe("entryText", () => {
    it("is one line, then the details", () => {
        expect(entryText(entry())).toBe(
            "2026-12-08 12:00:05 INFO [Sync] Synced My Library",
        );
        expect(entryText(entry({ level: "warn", details: "why" }))).toBe(
            "2026-12-08 12:00:05 WARN [Sync] Synced My Library\nwhy",
        );
    });
});
