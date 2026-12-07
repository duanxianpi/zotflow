/**
 * Writes to a library's own rows: its collections, their cursor and its
 * sync time. Sync decides when; the store writes. Collections are
 * pull-only (nothing in the plugin edits one), so the server copy always
 * wins and a write repeated after a crash changes nothing.
 */
import type { IDBZoteroCollection } from "modules/store/core/schema";
import type { ZotFlowDB } from "modules/store/worker/db";

/** Store collections as the server sent them, over any stored copy. */
export async function putCollections(
    db: ZotFlowDB,
    collections: readonly IDBZoteroCollection[],
): Promise<void> {
    if (collections.length === 0) return;
    await db.transaction("rw", db.collections, () =>
        db.collections.bulkPut([...collections]),
    );
}

/**
 * Delete collections the server deleted, each with its subcollections.
 * Returns how many were stored and are gone.
 */
export async function deleteCollections(
    db: ZotFlowDB,
    libraryID: number,
    keys: readonly string[],
): Promise<number> {
    if (keys.length === 0) return 0;
    return db.transaction("rw", db.collections, async () => {
        let removed = 0;
        for (const key of keys) {
            if (!(await db.collections.get([libraryID, key]))) continue;
            const family = [
                key,
                ...(await collectionDescendants(db, libraryID, key)),
            ];
            await db.collections.bulkDelete(
                family.map((k): [number, string] => [libraryID, k]),
            );
            removed += family.length;
        }
        return removed;
    });
}

async function collectionDescendants(
    db: ZotFlowDB,
    libraryID: number,
    key: string,
): Promise<string[]> {
    const out: string[] = [];
    const seen = new Set([key]);
    let frontier = [key];
    while (frontier.length > 0) {
        const next: string[] = [];
        for (const parent of frontier) {
            const children = await db.collections
                .where({ libraryID, parentCollection: parent })
                .toArray();
            for (const c of children) {
                if (seen.has(c.key)) continue;
                seen.add(c.key);
                out.push(c.key);
                next.push(c.key);
            }
        }
        frontier = next;
    }
    return out;
}

/**
 * The collection cursor. Write it only once the collections up to it are
 * stored: a crash before then leaves the old cursor, and the next sync
 * pulls the same collections again.
 */
export async function setCollectionVersion(
    db: ZotFlowDB,
    libraryID: number,
    version: number,
): Promise<void> {
    await db.libraries.update(libraryID, { collectionVersion: version });
}

/** When the library last finished a sync; shown on the Sync page. */
export async function markSynced(
    db: ZotFlowDB,
    libraryID: number,
    syncedAt: string,
): Promise<void> {
    await db.libraries.update(libraryID, { syncedAt });
}
