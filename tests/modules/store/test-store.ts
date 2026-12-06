/**
 * Store fixtures.
 *
 * Tests run the real store (`ZotFlowDB`) against `fake-indexeddb`
 * (installed in tests/setup.ts). That keeps the real schema, compound
 * indexes and version upgrades under test, which is where the query bugs
 * live.
 *
 * `createTestStore()` gives each test a fresh, empty store; the seed helpers
 * write rows into the store they are given.
 */
import { ZotFlowDB } from "modules/store/worker/db";

import type {
    IDBZoteroLibrary,
    IDBZoteroKey,
    AnyIDBZoteroItem,
    IDBZoteroCollection,
} from "modules/store/contracts/db-schema";

let stores = 0;

/**
 * A new, empty store under a name no other test uses. Opening it runs the
 * real version-upgrade chain, so a broken `version(n)` block fails here
 * rather than in production.
 */
export async function createTestStore(): Promise<ZotFlowDB> {
    stores += 1;
    const db = new ZotFlowDB(`zotflow-test-${stores}`);
    await db.open();
    return db;
}

const ISO = "2026-01-01T00:00:00.000Z";

/** Seed a library row. Versions default to 0 — i.e. never synced. */
export async function seedLibrary(
    db: ZotFlowDB,
    overrides: Partial<IDBZoteroLibrary> & { id: number },
): Promise<IDBZoteroLibrary> {
    const library: IDBZoteroLibrary = {
        type: "user",
        name: `Library ${overrides.id}`,
        collectionVersion: 0,
        itemVersion: 0,
        syncedAt: ISO,
        ...overrides,
    };
    await db.libraries.put(library);
    return library;
}

/** Seed the API-key row that `startSync` reads before doing anything else. */
export async function seedKey(
    db: ZotFlowDB,
    overrides: Partial<IDBZoteroKey> & { key: string; userID: number },
): Promise<IDBZoteroKey> {
    const keyRow = {
        username: "test-user",
        displayName: "Test User",
        access: {
            user: { library: true, files: true, notes: true, write: true },
        },
        joinedGroups: [],
        ...overrides,
    };
    await db.keys.put(keyRow);
    return keyRow;
}

/**
 * Seed an item. `raw` mirrors what the Zotero API returns, since sync pushes
 * `item.raw` straight back to the server.
 */
export async function seedItem(
    db: ZotFlowDB,
    overrides: Partial<AnyIDBZoteroItem> & { libraryID: number; key: string },
): Promise<AnyIDBZoteroItem> {
    const { libraryID, key } = overrides;
    const item = {
        itemType: "journalArticle",
        parentItem: "",
        trashed: 0,
        title: `Item ${key}`,
        collections: [],
        dateAdded: ISO,
        dateModified: ISO,
        version: 1,
        searchCreators: [],
        searchTags: [],
        syncStatus: "synced",
        synced: 1,
        syncedAt: ISO,
        raw: {
            key,
            version: 1,
            library: { type: "user", id: libraryID, name: "Library" },
            data: {
                key,
                version: 1,
                itemType: "journalArticle",
                title: `Item ${key}`,
                dateAdded: ISO,
                dateModified: ISO,
                collections: [],
                tags: [],
                relations: {},
            },
        },
        ...overrides,
    } as unknown as AnyIDBZoteroItem;
    // `synced` follows a `syncStatus` override (the column v7 derives from
    // it), unless the test sets it itself.
    if (overrides.synced === undefined) {
        item.synced = ["created", "updated", "conflict"].includes(
            item.syncStatus,
        )
            ? 0
            : 1;
    }
    if (item.syncStatus === "ignore") item.localOnly = true;
    if (item.syncStatus === "created" && overrides.version === undefined)
        item.version = 0;
    await db.items.put(item);
    // v7 keeps a conflict's facts in its own table: a row seeded in
    // conflict gets a plain both-sides-changed record (tests that need
    // another kind overwrite it).
    if (item.syncStatus === "conflict") {
        await db.syncConflicts.put({
            libraryID,
            key,
            kind: "changed",
            remote: {
                ...(item.raw?.data as unknown as Record<string, unknown>),
                title: `Remote ${key}`,
            },
            remoteVersion: (item.version ?? 1) + 1,
            fields: ["title"],
            createdAt: ISO,
        });
    }
    return item;
}

/** Seed a collection row. */
export async function seedCollection(
    db: ZotFlowDB,
    overrides: Partial<IDBZoteroCollection> & {
        libraryID: number;
        key: string;
    },
): Promise<IDBZoteroCollection> {
    const { libraryID, key } = overrides;
    const collection = {
        version: 1,
        name: `Collection ${key}`,
        parentCollection: "",
        trashed: 0,
        syncStatus: "synced",
        syncedAt: ISO,
        syncError: "",
        raw: {
            key,
            version: 1,
            library: { type: "user", id: libraryID, name: "Library" },
            data: {
                key,
                version: 1,
                name: `Collection ${key}`,
                parentCollection: false,
            },
        },
        ...overrides,
    } as unknown as IDBZoteroCollection;
    await db.collections.put(collection);
    return collection;
}
