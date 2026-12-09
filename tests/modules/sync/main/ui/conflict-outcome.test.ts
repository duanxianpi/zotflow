/** What a choice does, as the Conflicts page shows it before it is carried out. */
import { describe, expect, test } from "vitest";

import {
    offersAll,
    outcomeOf,
    resolutionOf,
    sourceOf,
} from "modules/sync/main/ui/conflict-outcome";

import type { ConflictItemInfo } from "modules/sync/protocol/conflicts";

const conflict = {
    kind: "changed",
    fields: [
        { field: "title", merge: "conflict" },
        { field: "tags", merge: "combined" },
        { field: "date", merge: "remote" },
        { field: "url", merge: "local" },
    ],
} as ConflictItemInfo;

const sources = (choice: Parameters<typeof sourceOf>[1]) =>
    conflict.fields.map((field) => sourceOf(field, choice));

describe("an item changed on both sides", () => {
    test("without a choice, only the conflict is open", () => {
        const choice = { side: null, all: false };
        expect(sources(choice)).toEqual([null, "combined", "remote", "local"]);
        expect(outcomeOf(conflict, choice)).toBeUndefined();
        expect(resolutionOf(choice)).toBeNull();
        // "All fields" alone says nothing yet.
        expect(sources({ side: null, all: true })).toEqual(sources(choice));
    });

    test("a side decides the conflict, the rest merges", () => {
        const choice = { side: "keep-local", all: false } as const;
        expect(sources(choice)).toEqual([
            "local",
            "combined",
            "remote",
            "local",
        ]);
        expect(outcomeOf(conflict, choice)).toEqual({
            push: 3,
            pull: 2,
            loses: "Zotero's changes to 1 field are overwritten.",
        });
        expect(resolutionOf(choice)).toBe("keep-local");
    });

    test("a side for all fields takes them all", () => {
        const choice = { side: "accept-remote", all: true } as const;
        expect(new Set(sources(choice))).toEqual(new Set(["remote"]));
        expect(outcomeOf(conflict, choice)).toEqual({
            push: 0,
            pull: 4,
            loses: "Your changes to 3 fields here are discarded.",
        });
        expect(resolutionOf(choice)).toBe("accept-remote-copy");
    });

    test("all fields are offered only where that means something else", () => {
        expect(offersAll(conflict)).toBe(true);
        expect(
            offersAll({ ...conflict, fields: conflict.fields.slice(0, 1) }),
        ).toBe(false);
        expect(
            offersAll({ ...conflict, fields: conflict.fields.slice(1) }),
        ).toBe(false);
        expect(offersAll({ ...conflict, kind: "refused" })).toBe(false);
    });
});

test("any other conflict: the worker says what each side does", () => {
    const outcome = { hint: "h", effect: "e", push: 0, pull: 1, loses: "l" };
    expect(
        outcomeOf(
            {
                ...conflict,
                kind: "refused",
                outcomes: {
                    "keep-local": { ...outcome, push: 1 },
                    "accept-remote": outcome,
                },
            },
            { side: "accept-remote", all: false },
        ),
    ).toBe(outcome);
});
