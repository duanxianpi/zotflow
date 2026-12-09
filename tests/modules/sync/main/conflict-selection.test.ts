/**
 * Where the user is on the Conflicts page. It outlives the page: what was
 * open and chosen is there again, unless the conflict is another one by now.
 */
import { describe, expect, test } from "vitest";

import { groupConflicts } from "modules/sync/main/conflict-entries";
import { ConflictSelection } from "modules/sync/main/conflict-selection";

import type { ConflictItemInfo } from "modules/sync/protocol/conflicts";

function conflict(
    key: string,
    over: Partial<ConflictItemInfo> = {},
): ConflictItemInfo {
    return {
        libraryID: 1,
        key,
        title: key,
        kind: "changed",
        fields: [{ field: "title", localValue: "a", remoteValue: "b" }],
        ...over,
    } as ConflictItemInfo;
}

function setup(...keys: string[]) {
    const selection = new ConflictSelection();
    // As read from the worker: new objects every time.
    const read = (...conflicts: (string | ConflictItemInfo)[]) => {
        const entries = groupConflicts(
            conflicts.map((c) => (typeof c === "string" ? conflict(c) : c)),
            [1],
        );
        selection.update(entries);
        return entries;
    };
    return { selection, read, entries: read(...keys) };
}

describe("a conflict that is read again", () => {
    test("stays open, with the choice made for it", () => {
        const { selection, read, entries } = setup("A", "B");
        selection.choose(entries[1]!, { side: "keep-local" });
        selection.choose(entries[1]!, { all: true });

        const again = read("NEW", "A", "B");

        expect(selection.get().selected).toBe("1:B");
        expect(selection.choiceFor(again[2]!)).toEqual({
            side: "keep-local",
            all: true,
        });
    });

    test.each<[string, Partial<ConflictItemInfo>]>([
        ["a value", { fields: [{ field: "title", remoteValue: "c" }] }],
        ["its kind", { kind: "remote-deleted" }],
        ["what is possible", { keepLocalBlocked: "No parent" }],
    ])("has to be decided anew when %s changed", (_what, change) => {
        const { selection, read, entries } = setup("A");
        selection.choose(entries[0]!, { side: "keep-local" });

        const again = read(conflict("A", change));

        expect(selection.get().selected).toBe("1:A");
        expect(selection.choiceFor(again[0]!).side).toBeNull();
    });

    test("keeps its choice when only its title in the list changed", () => {
        const { selection, read, entries } = setup("A");
        selection.choose(entries[0]!, { side: "keep-local" });

        const again = read(conflict("A", { title: "renamed" }));

        expect(selection.choiceFor(again[0]!).side).toBe("keep-local");
    });
});

describe("the open conflict is gone", () => {
    test("after the user resolved it, the one in its place opens", async () => {
        const { selection, read, entries } = setup("A", "B", "C");
        await selection.resolve(entries[1]!, () => {
            expect(selection.get().resolving).toBe(true);
            return Promise.resolve(true);
        });
        // React draws the new list later than the resolution ends.
        read("A", "C");

        expect(selection.get()).toEqual({ selected: "1:C", resolving: false });
    });

    test("after the last one of the list, the one before it opens", async () => {
        const { selection, read, entries } = setup("A", "B");
        await selection.resolve(entries[1]!, () => {
            read("A");
            return Promise.resolve(true);
        });

        expect(selection.get().selected).toBe("1:A");
    });

    test("after the only one, the list", async () => {
        const { selection, read, entries } = setup("A");
        await selection.resolve(entries[0]!, () => Promise.resolve(true));
        read();

        expect(selection.get().selected).toBeNull();
    });

    test("without the user's doing, the list opens, not another conflict", () => {
        const { selection, read } = setup("A", "B");
        selection.select("1:A");

        read("B");

        expect(selection.get().selected).toBeNull();
    });

    test("an attempt that resolved nothing does not count", async () => {
        const { selection, read, entries } = setup("A", "B");
        await selection.resolve(entries[0]!, () => Promise.resolve(false));
        expect(selection.get()).toEqual({ selected: "1:A", resolving: false });

        read("B");

        expect(selection.get().selected).toBeNull();
    });
});

test("a choice is gone with its conflict", () => {
    const { selection, read, entries } = setup("A");
    selection.choose(entries[0]!, { side: "keep-local" });
    read();

    expect(selection.choiceFor(read("A")[0]!).side).toBeNull();
});

test("conflicts are in the order of the list: one library after the other", () => {
    const conflicts = [
        conflict("A"),
        conflict("B", { libraryID: 2 }),
        conflict("C"),
        conflict("D", { libraryID: 3 }),
    ];
    const order = (of: ConflictItemInfo[]) =>
        groupConflicts(of, [2, 1]).map((e) => e.id);
    expect(order(conflicts)).toEqual(["2:B", "1:A", "1:C", "3:D"]);
    expect(order(conflicts.slice(1))).toEqual(["2:B", "1:C", "3:D"]);
});
