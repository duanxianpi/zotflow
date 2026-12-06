/**
 * Writes to a library's own rows: its collections, its cursors and its
 * sync time. Sync decides when; the store writes. Collections are
 * pull-only (nothing in the plugin edits one), so the server copy always
 * wins and a write repeated after a crash changes nothing.
 */
import Dexie from "dexie";

import { settleJournal } from "modules/store/shared/decide";
import {
    leaveGroup,
    readKey,
    syncTransaction,
    SyncWriter,
} from "modules/store/worker/commit";

import type { IDBZoteroCollection } from "modules/store/shared/schema";
import type { ZotFlowDB } from "modules/store/worker/db";

function libraryRange(
    libraryID: number,
): [[number, unknown], [number, unknown]] {
    return [
        [libraryID, Dexie.minKey],
        [libraryID, Dexie.maxKey],
    ];
}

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

/** Delete collections the server deleted, each with its subcollections. */
export async function deleteCollections(
    db: ZotFlowDB,
    libraryID: number,
    keys: readonly string[],
): Promise<void> {
    if (keys.length === 0) return;
    await db.transaction("rw", db.collections, async () => {
        for (const key of keys) {
            if (!(await db.collections.get([libraryID, key]))) continue;
            const family = [
                key,
                ...(await collectionDescendants(db, libraryID, key)),
            ];
            await db.collections.bulkDelete(
                family.map((k): [number, string] => [libraryID, k]),
            );
        }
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

/**
 * End a download in one transaction: settle the upload journals the round
 * did not already settle (`skip`), then move the item cursor to `version`.
 * After a full sync (`fullSync`) the library no longer needs one. Either
 * all of it is stored or none: never settled journals under the old
 * cursor, nor a cursor past journals still open.
 */
export async function finishDownload(
    db: ZotFlowDB,
    libraryID: number,
    version: number,
    options: { skip?: ReadonlySet<string>; fullSync?: boolean } = {},
): Promise<void> {
    await syncTransaction(db, async () => {
        const journals = await db.uploadJournal
            .where("[libraryID+key]")
            .between(...libraryRange(libraryID))
            .toArray();
        const writer = new SyncWriter(db, libraryID);
        for (const j of journals) {
            if (options.skip?.has(j.key)) continue;
            const state = await readKey(db, libraryID, j.key);
            if (!state.journal) continue;
            const next = settleJournal(state);
            await writer.commit(j.key, state, next);
            const group = state.conflict?.group;
            if (group && !next.conflict)
                await leaveGroup(db, libraryID, group, j.key);
        }
        await db.libraries.update(
            libraryID,
            options.fullSync
                ? { itemVersion: version, needsFullSync: false }
                : { itemVersion: version },
        );
    });
}
