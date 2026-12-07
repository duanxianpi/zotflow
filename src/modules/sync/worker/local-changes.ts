import Dexie from "dexie";

import type { ZotFlowDB } from "modules/store/worker";

/** What a sync would upload from a library, and what waits on the user. */
export async function countLocalChanges(
    store: ZotFlowDB,
    libraryID: number,
): Promise<{ pushCount: number; conflictCount: number }> {
    const range: [[number, unknown], [number, unknown]] = [
        [libraryID, Dexie.minKey],
        [libraryID, Dexie.maxKey],
    ];
    const [created, updated, deletes, conflicts] = await Promise.all([
        store.items
            .where("[libraryID+syncStatus]")
            .equals([libraryID, "created"])
            .count(),
        store.items
            .where("[libraryID+syncStatus]")
            .equals([libraryID, "updated"])
            .count(),
        store.syncDeleteLog
            .where("[libraryID+key]")
            .between(...range)
            .primaryKeys(),
        store.syncConflicts
            .where("[libraryID+key]")
            .between(...range)
            .toArray(),
    ]);
    // A pending delete in conflict waits on the user, not on a sync.
    const inConflict = new Set(conflicts.map((c) => c.key));
    const pendingDeletes = deletes.filter(
        ([, key]) => !inConflict.has(key),
    ).length;
    // A remote deletion's members are resolved together: one conflict.
    const conflictCount = new Set(
        conflicts.map((c) => (c.group ? `group:${c.group}` : c.key)),
    ).size;
    return { pushCount: created + updated + pendingDeletes, conflictCount };
}
