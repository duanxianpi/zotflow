/**
 * The full comparison's "create again": an edited item the server no longer
 * has, and no deletion explains, is created there again. Whether an item is
 * one is decided in the transaction that marks it, on what it is by then.
 */
import { afterEach, describe, expect, test } from "vitest";
import { fullSync } from "modules/sync/worker/download";

import { deleteLocalItems, mutateItem } from "modules/store/worker";
import { beforeWrite, db } from "../fakes/db";
import { BACKEND, createSyncHarness, USER_ID } from "../fakes/sync-harness";

import type { SyncHarness } from "../fakes/sync-harness";

let h: SyncHarness;
afterEach(() => h?.dispose());

const row = (key: string) => db.items.get([USER_ID, key]);
const conflict = (key: string) => db.syncConflicts.get([USER_ID, key]);

/**
 * An edited note and an untouched item, both missing on the server with no
 * record of a deletion.
 */
async function missing() {
    h = await createSyncHarness();
    const lib = h.server.library(USER_ID);
    lib.addItem({ key: "PARENT01", data: { title: "p" } });
    lib.addItem({
        key: "NOTEAAAA",
        data: { itemType: "note", note: "<p>n</p>" },
    });
    await h.sync.startSync();
    await mutateItem(db, USER_ID, "NOTEAAAA", "note", (d) => {
        d.note = "<p>mine</p>";
    });
    lib.items.delete("PARENT01");
    lib.items.delete("NOTEAAAA");
}

/** A full sync with `change` made after the candidates were found. */
async function fullSyncWith(change: () => Promise<unknown>) {
    const ran = beforeWrite(change);
    await fullSync(h.run());
    expect(ran()).toBe(true);
}

// Local has no deletion record to expire: missing there is deleted there.
describe.skipIf(BACKEND === "local")("an edited item to create again", () => {
    test("is marked for it when nothing changed", async () => {
        await missing();
        await fullSync(h.run());

        expect(await row("NOTEAAAA")).toMatchObject({
            version: 0,
            syncStatus: "created",
        });
        expect(await row("PARENT01")).toBeUndefined();
    });

    test("in a conflict by then, is a remote deletion for the user", async () => {
        await missing();
        await fullSyncWith(() =>
            db.syncConflicts.put({
                libraryID: USER_ID,
                key: "NOTEAAAA",
                kind: "refused",
                remoteVersion: 0,
                fields: [],
                createdAt: "2026-01-01T00:00:00Z",
            }),
        );

        expect(await conflict("NOTEAAAA")).toMatchObject({
            kind: "remote-deleted",
            group: "NOTEAAAA",
        });
        expect((await row("NOTEAAAA"))!.version).toBeGreaterThan(0);
    });

    test("under a missing parent by then, joins the parent's deletion", async () => {
        await missing();
        await fullSyncWith(() =>
            mutateItem(db, USER_ID, "NOTEAAAA", "note", (d) => {
                d.parentItem = "PARENT01";
            }),
        );

        expect(await conflict("NOTEAAAA")).toMatchObject({
            kind: "remote-deleted",
            group: "PARENT01",
        });
        expect((await row("NOTEAAAA"))!.version).toBeGreaterThan(0);
    });

    test("no longer edited by then, is removed like any other", async () => {
        await missing();
        await fullSyncWith(() =>
            db.items.update([USER_ID, "NOTEAAAA"], {
                synced: 1,
                syncStatus: "synced",
            }),
        );

        expect(await row("NOTEAAAA")).toBeUndefined();
        expect(await db.syncConflicts.count()).toBe(0);
    });

    test("deleted here by then, stays deleted", async () => {
        h = await createSyncHarness();
        const lib = h.server.library(USER_ID);
        lib.addItem({ key: "AAAAAAAA", data: { title: "a" } });
        await h.sync.startSync();
        await mutateItem(db, USER_ID, "AAAAAAAA", (d) => {
            d.tags = [{ tag: "mine" }];
        });
        lib.items.delete("AAAAAAAA");

        await fullSyncWith(() => deleteLocalItems(db, USER_ID, ["AAAAAAAA"]));

        expect(await row("AAAAAAAA")).toBeUndefined();
        expect(await db.syncDeleteLog.count()).toBe(0);
        expect(await db.syncConflicts.count()).toBe(0);
    });

    test("already waiting on the user as deleted, is left as it is", async () => {
        await missing();
        const waiting = {
            libraryID: USER_ID,
            key: "NOTEAAAA",
            kind: "remote-deleted" as const,
            remoteVersion: 0,
            fields: [],
            group: "GRANDPA1",
            createdAt: "2026-01-01T00:00:00Z",
        };
        await fullSyncWith(() => db.syncConflicts.put(waiting));

        expect(await conflict("NOTEAAAA")).toEqual(waiting);
        expect((await row("NOTEAAAA"))!.version).toBeGreaterThan(0);
    });
});
