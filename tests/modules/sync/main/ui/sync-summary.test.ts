/** What the Activity Center says a sync would do. */
import { expect, test } from "vitest";

import { summarize } from "modules/sync/main/ui/sync-summary";

import type { LibraryRow } from "modules/sync/protocol/libraries";
import type { PullCount } from "modules/sync/main/library-overview";

const IDLE = { all: false, libraries: new Set<number>() };

const library = (id: number, over: Partial<LibraryRow> = {}) =>
    ({
        id,
        name: `Library ${id}`,
        mode: "bidirectional",
        syncedAt: `2026-12-0${id}T08:00:00Z`,
        pushCount: 0,
        conflictCount: 0,
        ...over,
    }) as LibraryRow;

const pulls = (...counts: PullCount[]) =>
    new Map(counts.map((count, i) => [i + 1, count]));

test("adds up the libraries that sync", () => {
    const libraries = [
        library(1, { pushCount: 3 }),
        library(2),
        library(3, { mode: "ignored", pushCount: 9 }),
    ];
    expect(summarize(libraries, pulls(12, 1), IDLE)).toEqual({
        title: "16 changes to sync",
        up: 3,
        down: 13,
        syncedAt: "2026-12-02T08:00:00Z",
    });
});

test("does not claim to know what Zotero has not answered", () => {
    const libraries = [library(1), library(2)];
    const of = (...counts: PullCount[]) =>
        summarize(libraries, pulls(...counts), IDLE);
    expect(of(5)).toMatchObject({
        title: "Checking for changes",
        down: "loading",
    });
    expect(of(5, "error")).toMatchObject({
        title: "Could not reach Zotero",
        down: "error",
    });
});

test.each([
    ["1 change to sync", [library(1, { pushCount: 1 })], IDLE],
    ["Everything is in sync", [library(1)], IDLE],
    ["Everything else is in sync", [library(1, { conflictCount: 2 })], IDLE],
    [
        "Syncing Library 1",
        [library(1, { pushCount: 1 })],
        { all: false, libraries: new Set([1]) },
    ],
    [
        "Syncing your libraries",
        [library(1)],
        { all: true, libraries: new Set<number>() },
    ],
])("%s", (title, libraries, syncing) => {
    expect(summarize(libraries, pulls(0), syncing).title).toBe(title);
});
