/**
 * The end of a download: open upload journals are settled and the item
 * cursor moves in one transaction.
 */
import { afterEach, describe, expect, test } from "vitest";

import { db } from "../fakes/db";
import { createSyncHarness, USER_ID } from "../fakes/sync-harness";

import type { SyncHarness } from "../fakes/sync-harness";

let h: SyncHarness;
afterEach(() => h?.dispose());

async function journal(key: string) {
    await db.uploadJournal.put({
        libraryID: USER_ID,
        key,
        sent: {},
        baseVersion: 1,
        revision: 1,
        sentAt: "2026-01-01T00:00:00Z",
    });
}

/** A synced library that changed on the server since. */
async function changedLibrary() {
    h = await createSyncHarness();
    const lib = h.server.library(USER_ID);
    lib.addItem({ key: "AAAAAAAA", data: { title: "a" } });
    await h.sync.startSync();
    const before = (await db.libraries.get(USER_ID))!.itemVersion!;
    lib.addItem({ key: "BBBBBBBB", data: { title: "b" } });
    return { lib, before };
}

describe("a finished download", () => {
    test("settles the journals, all but those of objects it queued", async () => {
        const { lib, before } = await changedLibrary();
        lib.addItem({
            key: "ORPHAN01",
            data: { itemType: "note", parentItem: "MISSING1", note: "n" },
        });
        await journal("AAAAAAAA");
        await journal("ORPHAN01");

        await h.sync.startSync();

        expect((await db.uploadJournal.toArray()).map((j) => j.key)).toEqual([
            "ORPHAN01",
        ]);
        expect((await db.libraries.get(USER_ID))!.itemVersion).toBeGreaterThan(
            before,
        );
    });

    test("clears the need for a full sync once one is done", async () => {
        const { before } = await changedLibrary();
        await db.libraries.update(USER_ID, { needsFullSync: true });
        await h.sync.startSync();
        const library = (await db.libraries.get(USER_ID))!;
        expect(library.needsFullSync).toBe(false);
        expect(library.itemVersion).toBeGreaterThan(before);
    });

    test("keeps the journals when the cursor cannot be written", async () => {
        const { before } = await changedLibrary();
        await journal("AAAAAAAA");
        const fail = (changes: object) => {
            if ("itemVersion" in changes) throw new Error("disk full");
        };
        db.libraries.hook("updating", fail);

        const result = await h.sync.startSync();

        db.libraries.hook("updating").unsubscribe(fail);
        expect(result.failures[0]?.message).toContain("disk full");
        expect(await db.uploadJournal.count()).toBe(1);
        expect((await db.libraries.get(USER_ID))!.itemVersion).toBe(before);
    });
});
