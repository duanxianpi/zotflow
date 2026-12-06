import Dexie from "dexie";

import { itemTitle } from "modules/store/core/normalize";
import {
    migrateRowV7,
    needsWholeRow,
    planV7Migration,
    toV6Index,
} from "modules/store/core/migrate-v7";
import { BASE_FIELD_MAP } from "common/zotero/base-fields";

import type { IndexableTypePart, Table } from "dexie";
import type {
    IDBZoteroCollection,
    IDBZoteroLibrary,
    AnyIDBZoteroItem,
    IDBZoteroKey,
    IDBZoteroGroup,
    IDBSyncCache,
    IDBSyncConflict,
    IDBSyncDeleteLog,
    IDBSyncGroup,
    IDBSyncQueueEntry,
    IDBUploadJournal,
} from "modules/store/core/schema";
import type {
    IDBCslCacheEntry,
    IDBMetaRow,
    IDBZoteroFile,
} from "modules/store/worker/rows";
import type { V6Index, V6Row } from "modules/store/core/migrate-v7";

/**
 * A connection's store: the Dexie database with ZotFlow's IndexedDB schema.
 * The connection layer opens one per connection and passes it to whoever
 * needs it; nothing in the store holds a module-level instance.
 */
export class ZotFlowDB extends Dexie {
    keys!: Table<IDBZoteroKey, string>;
    groups!: Table<IDBZoteroGroup, number>;
    items!: Table<AnyIDBZoteroItem, [number, string]>;
    collections!: Table<IDBZoteroCollection, [number, string]>;
    libraries!: Table<IDBZoteroLibrary, number>;
    files!: Table<IDBZoteroFile, [number, string]>;
    cslCache!: Table<IDBCslCacheEntry, string>;
    syncCache!: Table<IDBSyncCache, [number, string]>;
    syncDeleteLog!: Table<IDBSyncDeleteLog, [number, string]>;
    syncConflicts!: Table<IDBSyncConflict, [number, string]>;
    syncGroups!: Table<IDBSyncGroup, [number, string]>;
    syncQueue!: Table<IDBSyncQueueEntry, [number, string]>;
    uploadJournal!: Table<IDBUploadJournal, [number, string]>;
    meta!: Table<IDBMetaRow, string>;

    /** `name` is the IndexedDB database name; the caller picks it. */
    constructor(name: string) {
        super(name);

        // Schema Definition
        this.version(1).stores({
            // Zotero Key
            keys: "&key",

            // Zotero Group
            groups: "&id",

            // Zotero Libraries
            libraries: "&id",

            // Zotero Collections
            collections: `
                &[libraryID+key], 
                [libraryID+trashed],
                [libraryID+syncStatus]
            `,

            // Zotero Items
            items: `
                &[libraryID+key], 
                [libraryID+syncStatus],
                [libraryID+itemType+trashed],
                [libraryID+parentItem+itemType+trashed],
                *collections, 
                *searchCreators, 
                *searchTags, 
                dateModified
            `,

            // Zotero Files
            files: "&[libraryID+key], md5, lastAccessedAt",
        });

        // v2: Add [libraryID+parentCollection] index to collections
        this.version(2).stores({
            collections: `
                &[libraryID+key], 
                [libraryID+trashed],
                [libraryID+syncStatus],
                [libraryID+parentCollection]
            `,
        });

        // v3: Add lastAccessedAt index to items
        this.version(3).stores({
            items: `
                &[libraryID+key], 
                [libraryID+syncStatus],
                [libraryID+itemType+trashed],
                [libraryID+parentItem+itemType+trashed],
                *collections, 
                *searchCreators, 
                *searchTags, 
                dateModified,
                lastAccessedAt
            `,
        });

        // v4: Store cached file bytes as ArrayBuffer instead of Blob.
        // WebKit/iPadOS IndexedDB Blob handles detach intermittently, causing
        // spurious read failures and needless re-downloads. The indexes are
        // unchanged, but old records hold a `blob` field the new code no longer
        // reads; the cache is fully regenerable from Zotero, so clear it.
        this.version(4).upgrade(async (tx) => {
            await tx.table("files").clear();
        });

        // v5: Key-value cache for the CSL renderer (styles, locales, index).
        this.version(5).stores({
            cslCache: "&key",
        });

        // v6: Titles are now base-field mapped (case → caseName, statute →
        // nameOfAct, email → subject). Delta sync never refetches unchanged
        // items, so backfill the titles those types were stored without.
        this.version(6).upgrade(async (tx) => {
            const mappedTypes = new Set(
                Object.keys(BASE_FIELD_MAP).filter(
                    (type) => BASE_FIELD_MAP[type]?.title,
                ),
            );
            await tx
                .table<AnyIDBZoteroItem>("items")
                .filter((item) => !item.title && mappedTypes.has(item.itemType))
                .modify((item) => {
                    if (item.raw?.data) item.title = itemTitle(item.raw.data);
                });
        });

        // v7: the sync model of docs/sync-architecture.md. Each sync fact
        // gets its own place: `synced` on the row, the merge base in
        // `syncCache`, pending deletes in `syncDeleteLog`, conflicts (and
        // remote-deletion groups) in their tables, retries in `syncQueue`,
        // writes of unknown outcome in `uploadJournal`. `syncStatus` stays,
        // derived. See src/modules/store/core/migrate-v7.ts for the mapping.
        this.version(7)
            .stores({
                syncCache: "&[libraryID+key]",
                syncDeleteLog: "&[libraryID+key]",
                syncConflicts: "&[libraryID+key], [libraryID+group]",
                syncGroups: "&[libraryID+id]",
                syncQueue: "&[libraryID+key], [libraryID+lastCheck]",
                uploadJournal: "&[libraryID+key]",
            })
            .upgrade(async (tx) => {
                const items = tx.table<V6Row, [number, string]>("items");
                // Pass 1: a light index of every row, whole copies of the
                // few the plan needs.
                const index: V6Index[] = [];
                const whole: V6Row[] = [];
                await items.each((r) => {
                    const entry = toV6Index(r);
                    index.push(entry);
                    if (needsWholeRow(entry)) whole.push(r);
                });
                const plan = planV7Migration(
                    index,
                    whole,
                    new Date().toISOString(),
                );

                // Pass 2: each row rewritten in place.
                await items.bulkDelete(plan.removed);
                const conflictOf = new Map(
                    plan.conflicts.map((c) => [`${c.libraryID}/${c.key}`, c]),
                );
                await items.toCollection().modify((r) => {
                    migrateRowV7(r, conflictOf.get(`${r.libraryID}/${r.key}`));
                });
                // A full download once: 1.6.6 could drop rows the server
                // still has, behind the cursor (see migrate-v7.ts).
                await tx
                    .table("libraries")
                    .toCollection()
                    .modify({ needsFullSync: true });
                await tx.table("syncDeleteLog").bulkPut(plan.deleteLog);
                await tx.table("syncConflicts").bulkPut(plan.conflicts);
                await tx.table("syncGroups").bulkPut(plan.groups);
            });

        // v8: facts about the database itself, such as which vault claimed
        // 1.x's shared `zotflow-dev` (src/modules/connection/worker/store-choice.ts). 1.x
        // still opens a v8 database: Dexie 4 reopens at the installed
        // version when the declared one is older.
        this.version(8).stores({
            meta: "&key",
        });
    }
}

/**
 * Generate the Cartesian product of an array of arrays.
 *
 * @param arrays The input array of arrays, e.g. [[1, 2], ['a', 'b']]
 * @returns All possible combinations
 */
export function getCombinations(
    arrays: IndexableTypePart[][],
): IndexableTypePart[][] {
    return arrays.reduce<IndexableTypePart[][]>(
        (acc, currList) => {
            return acc.flatMap((prevCombination) => {
                return currList.map((item) => {
                    return [...prevCombination, item];
                });
            });
        },
        [[]],
    );
}
