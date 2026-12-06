/**
 * The store's write paths on an injected database: each call writes the
 * store it is given and nothing else.
 */
import { describe, test, expect, beforeEach } from "vitest";

import {
    createLocalItems,
    deleteLocalItems,
    mutateItem,
    newLocalItem,
} from "modules/store/worker";
import { createTestStore, seedItem } from "../test-store";

import type { ZotFlowDB } from "modules/store/worker";
import type { ZoteroItem } from "common/zotero/api";
import type { NoteData } from "common/zotero/item-data";

const LIB = 1;

let db: ZotFlowDB;

beforeEach(async () => {
    db = await createTestStore();
});

describe("a local edit", () => {
    test("marks the row unsynced and keeps the server copy as merge base", async () => {
        await seedItem(db, { libraryID: LIB, key: "ITEM0001" });

        const row = await mutateItem(
            db,
            LIB,
            "ITEM0001",
            "journalArticle",
            (data) => {
                data.title = "Edited";
            },
        );

        expect(row).toMatchObject({
            title: "Edited",
            synced: 0,
            localRevision: 1,
            syncStatus: "updated",
        });
        expect(await db.syncCache.get([LIB, "ITEM0001"])).toMatchObject({
            version: 1,
            data: { title: "Item ITEM0001" },
        });
    });

    test("of an item of another type, or none, writes nothing", async () => {
        await seedItem(db, { libraryID: LIB, key: "ITEM0001" });

        expect(
            await mutateItem(db, LIB, "ITEM0001", "book", () => {}),
        ).toBeUndefined();
        expect(await mutateItem(db, LIB, "MISSING1", () => {})).toBeUndefined();
        expect((await db.items.get([LIB, "ITEM0001"]))?.synced).toBe(1);
        expect(await db.syncCache.count()).toBe(0);
    });
});

test("a local delete removes the row and logs the delete for upload", async () => {
    await seedItem(db, { libraryID: LIB, key: "ITEM0001" });

    const result = await deleteLocalItems(db, LIB, ["ITEM0001"]);

    expect(result).toEqual({ removed: ["ITEM0001"], trashed: [] });
    expect(await db.items.get([LIB, "ITEM0001"])).toBeUndefined();
    expect(await db.syncDeleteLog.get([LIB, "ITEM0001"])).toMatchObject({
        version: 1,
    });
});

test("an item created here is stored to be pushed", async () => {
    const raw = {
        key: "NOTE0001",
        version: 0,
        library: { type: "user", id: LIB, name: "Library", links: {} },
        links: {},
        meta: { numChildren: 0 },
        data: {
            key: "NOTE0001",
            version: 0,
            itemType: "note",
            note: "<p>Hello</p>",
            dateAdded: "2026-01-01T00:00:00Z",
            dateModified: "2026-01-01T00:00:00Z",
            tags: [],
            relations: {},
            deleted: false,
        },
    } satisfies ZoteroItem<NoteData>;

    await createLocalItems(db, LIB, [newLocalItem(raw, LIB, "push")]);

    expect(await db.items.get([LIB, "NOTE0001"])).toMatchObject({
        version: 0,
        synced: 0,
        syncStatus: "created",
    });
});

test("each store holds its own data", async () => {
    const other = await createTestStore();
    await seedItem(db, { libraryID: LIB, key: "ITEM0001" });
    await seedItem(other, { libraryID: LIB, key: "ITEM0001" });

    await mutateItem(db, LIB, "ITEM0001", () => {});

    expect((await db.items.get([LIB, "ITEM0001"]))?.synced).toBe(0);
    expect((await other.items.get([LIB, "ITEM0001"]))?.synced).toBe(1);
    expect(await other.syncCache.count()).toBe(0);
});
