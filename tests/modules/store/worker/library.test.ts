/**
 * The store's writes to a library's own rows, its account and its claim:
 * the writes sync and the connection ask for instead of writing tables.
 */
import { describe, test, expect, beforeEach } from "vitest";

import {
    claimStore,
    deleteCollections,
    putAccount,
    putCollections,
    setCollectionVersion,
} from "modules/store/worker";
import { createTestStore, seedLibrary } from "../test-store";

import type { ZotFlowDB } from "modules/store/worker";
import type { IDBZoteroCollection } from "modules/store/core/schema";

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

describe("collections", () => {
    test("a deleted collection goes with its subcollections, others stay", async () => {
        await putCollections(db, [
            collection("PARENT01"),
            collection("CHILD001", "PARENT01"),
            collection("GRAND001", "CHILD001"),
            collection("OTHER001"),
        ]);

        expect(await deleteCollections(db, LIB, ["PARENT01", "MISSING1"])).toBe(
            3,
        );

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
