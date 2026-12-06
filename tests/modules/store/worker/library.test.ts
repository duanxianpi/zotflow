/**
 * The store's writes to a library's own rows, its account and its claim:
 * the writes sync and the connection ask for instead of writing tables.
 */
import { describe, test, expect, beforeEach, vi } from "vitest";

import {
    claimStore,
    deleteCollections,
    finishDownload,
    putAccount,
    putCollections,
    setCollectionVersion,
} from "modules/store/worker";
import { createTestStore, seedItem, seedLibrary } from "../test-store";

import type { ZotFlowDB } from "modules/store/worker";
import type { IDBZoteroCollection } from "modules/store/shared/schema";

const LIB = 1;

let db: ZotFlowDB;

beforeEach(async () => {
    db = await createTestStore();
});

function collection(key: string, parent: string | false = false) {
    return {
        libraryID: LIB,
        key,
        version: 1,
        name: key,
        parentCollection: parent,
    } as unknown as IDBZoteroCollection;
}

async function journal(key: string) {
    await seedItem(db, { libraryID: LIB, key });
    await db.uploadJournal.put({
        libraryID: LIB,
        key,
        sent: {},
        baseVersion: 1,
        revision: 1,
        sentAt: "2026-01-01T00:00:00Z",
    });
}

describe("collections", () => {
    test("a deleted collection goes with its subcollections, others stay", async () => {
        await putCollections(db, [
            collection("PARENT01"),
            collection("CHILD001", "PARENT01"),
            collection("GRAND001", "CHILD001"),
            collection("OTHER001"),
        ]);

        await deleteCollections(db, LIB, ["PARENT01", "MISSING1"]);

        expect((await db.collections.toArray()).map((c) => c.key)).toEqual([
            "OTHER001",
        ]);
    });

    test("the cursor is written on its own", async () => {
        await seedLibrary(db, { id: LIB, itemVersion: 7 });
        await setCollectionVersion(db, LIB, 12);
        expect(await db.libraries.get(LIB)).toMatchObject({
            collectionVersion: 12,
            itemVersion: 7,
        });
    });
});

describe("finishing a download", () => {
    test("settles the open journals and moves the cursor", async () => {
        await seedLibrary(db, { id: LIB, itemVersion: 3 });
        await journal("ITEM0001");
        await journal("ITEM0002");

        await finishDownload(db, LIB, 9, { skip: new Set(["ITEM0002"]) });

        expect((await db.uploadJournal.toArray()).map((j) => j.key)).toEqual([
            "ITEM0002",
        ]);
        expect((await db.libraries.get(LIB))?.itemVersion).toBe(9);
    });

    test("after a full sync, the library no longer needs one", async () => {
        await seedLibrary(db, { id: LIB, needsFullSync: true });
        await finishDownload(db, LIB, 4);
        expect((await db.libraries.get(LIB))?.needsFullSync).toBe(true);

        await finishDownload(db, LIB, 5, { fullSync: true });
        expect(await db.libraries.get(LIB)).toMatchObject({
            itemVersion: 5,
            needsFullSync: false,
        });
    });

    test("stores all of it or none: a failed cursor write keeps the journals", async () => {
        await seedLibrary(db, { id: LIB, itemVersion: 3 });
        await journal("ITEM0001");
        vi.spyOn(db.libraries, "update").mockRejectedValueOnce(
            new Error("disk full"),
        );

        await expect(finishDownload(db, LIB, 9)).rejects.toThrow("disk full");

        expect(await db.uploadJournal.count()).toBe(1);
        expect((await db.libraries.get(LIB))?.itemVersion).toBe(3);
    });
});

describe("an account", () => {
    const key = {
        key: "apikey",
        userID: 10,
        username: "u",
        displayName: "U",
        access: {},
        joinedGroups: [20],
    };
    const group = (name: string) =>
        ({ id: 20, name, version: 1 }) as unknown as Parameters<
            typeof putAccount
        >[2][number];

    test("adds a library row for each library not stored yet", async () => {
        await putAccount(db, key, [group("Lab")], () => "T0");
        expect(await db.libraries.toArray()).toMatchObject([
            { id: 10, type: "user", name: "My Library", syncedAt: "T0" },
            { id: 20, type: "group", name: "Lab", syncedAt: "T0" },
        ]);
    });

    test("carries a group's new name to its library, keeping its cursors", async () => {
        await putAccount(db, key, [group("Lab")], () => "T0");
        await db.libraries.update(20, { itemVersion: 8 });

        await putAccount(db, key, [group("Lab 2")], () => "T1");

        expect(await db.libraries.get(20)).toMatchObject({
            name: "Lab 2",
            itemVersion: 8,
            syncedAt: "T0",
        });
    });
});

describe("the claim", () => {
    test("the first claim holds", async () => {
        const mine = { appId: "vault-a", userID: 1 };
        expect(await claimStore(db, mine, "T0")).toEqual(mine);
        expect(
            await claimStore(db, { appId: "vault-b", userID: 1 }, "T1"),
        ).toEqual(mine);
        expect(await db.meta.get("claim")).toMatchObject({
            appId: "vault-a",
            claimedAt: "T0",
        });
    });
});
