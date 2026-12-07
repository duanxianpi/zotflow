/** The conflict list's query: everything it returns was true at one moment. */
import { describe, test, expect, beforeEach } from "vitest";

import { readConflicts, transact } from "modules/store/worker";
import { createTestStore, seedItem, seedLibrary } from "../test-store";

import type { ZotFlowDB } from "modules/store/worker";

const LIB = 1;
const KEYS = ["PARENT01", "CHILD001", "CHILD002"];

let db: ZotFlowDB;

beforeEach(async () => {
    db = await createTestStore();
    await seedLibrary(db, { id: LIB });
    for (const key of KEYS) {
        await seedItem(db, {
            libraryID: LIB,
            key,
            title: `Title ${key}`,
            parentItem: key === "PARENT01" ? "" : "PARENT01",
        });
        await db.syncConflicts.put({
            libraryID: LIB,
            key,
            kind: "remote-deleted",
            group: "PARENT01",
            remoteVersion: 3,
            fields: [],
            createdAt: "2026-12-06T00:00:00Z",
        });
    }
});

describe("readConflicts", () => {
    test("each conflict comes with its item and the titles around it", async () => {
        const all = await readConflicts(db);
        const byKey = new Map(all.map((c) => [c.conflict.key, c]));

        expect([...byKey.keys()].sort()).toEqual([...KEYS].sort());
        expect(byKey.get("CHILD001")!.state.row?.key).toBe("CHILD001");
        expect(byKey.get("CHILD001")!.parentTitle).toBe(
            byKey.get("PARENT01")!.state.row?.title,
        );
        expect(byKey.get("CHILD001")!.groupTitle).toBe(
            byKey.get("PARENT01")!.state.row?.title,
        );
        expect(byKey.get("PARENT01")!.parentTitle).toBeUndefined();
    });

    test("a resolution meanwhile is in all of the list or in none of it", async () => {
        const reading = readConflicts(db);
        const writing = transact(db, LIB, async (tx) => {
            for (const key of KEYS)
                await tx.update(key, (s) => ({
                    ...s,
                    row: undefined,
                    conflict: undefined,
                }));
        });
        const [all] = await Promise.all([reading, writing]);

        expect(all).toHaveLength(KEYS.length);
        for (const { conflict, state, groupTitle } of all) {
            expect(state.conflict).toEqual(conflict);
            expect(state.row).toBeDefined();
            expect(groupTitle).not.toBe("PARENT01");
        }
        expect(await readConflicts(db)).toEqual([]);
    });
});
