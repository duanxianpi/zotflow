import { readKey } from "modules/store/worker/commit";

import type { KeyState } from "modules/store/core/model";
import type { IDBSyncConflict } from "modules/store/core/schema";
import type { ZotFlowDB } from "modules/store/worker/db";

/** A conflict with what is stored about its item, all read at one moment. */
export interface StoredConflict {
    conflict: IDBSyncConflict;
    state: KeyState;
    /** The title of the item's parent, or its key without one. */
    parentTitle?: string;
    /** The title of the item whose deletion the conflict belongs to. */
    groupTitle?: string;
}

/**
 * Every conflict, across libraries. One read-only transaction: a sync or a
 * resolution that writes meanwhile is in all of the result or in none of it.
 */
export async function readConflicts(db: ZotFlowDB): Promise<StoredConflict[]> {
    return db.transaction(
        "r",
        [
            db.items,
            db.syncCache,
            db.syncDeleteLog,
            db.syncConflicts,
            db.uploadJournal,
        ],
        async () => {
            const titleOf = async (libraryID: number, key: string) => {
                const row =
                    (await db.items.get([libraryID, key])) ??
                    (await db.syncDeleteLog.get([libraryID, key]))?.snapshot;
                return row?.title || key;
            };
            const out: StoredConflict[] = [];
            for (const conflict of await db.syncConflicts.toArray()) {
                const { libraryID, key, group } = conflict;
                const state = await readKey(db, libraryID, key);
                const parent = (state.row ?? state.deleteLog?.snapshot)
                    ?.parentItem;
                out.push({
                    conflict,
                    state,
                    ...(parent
                        ? { parentTitle: await titleOf(libraryID, parent) }
                        : {}),
                    ...(group
                        ? { groupTitle: await titleOf(libraryID, group) }
                        : {}),
                });
            }
            return out;
        },
    );
}
