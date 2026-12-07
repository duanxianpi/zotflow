/** What waits in one library to be uploaded, and what may go now. */
import { isDue } from "modules/sync/worker/retry-queue";

import type { AnyIDBZoteroItem } from "modules/store/core/schema";
import type { LibraryRun } from "modules/sync/worker/library-run";

/**
 * Rows to upload, parents first: unsynced, not in conflict, no write of
 * unknown outcome, not waiting on the retry queue, and not under a new
 * item that cannot be created yet.
 */
export async function uploadCandidates(
    run: LibraryRun,
): Promise<AnyIDBZoteroItem[]> {
    const { libraryID } = run;
    const dirty = await run.store.items
        .where("[libraryID+syncStatus]")
        .anyOf([
            [libraryID, "created"],
            [libraryID, "updated"],
        ])
        .toArray();
    if (dirty.length === 0) return [];

    const { notes: hasNotesAccess } = await run.libraries.access(libraryID);
    const ids = dirty.map((r): [number, string] => [libraryID, r.key]);
    const [journals, queue] = await Promise.all([
        run.store.uploadJournal.bulkGet(ids),
        run.store.syncQueue.bulkGet(ids),
    ]);
    const now = run.now();
    let heldNotes = 0;
    const eligible = dirty.filter((r, i) => {
        if (journals[i]) return false;
        const q = queue[i];
        if (q && !isDue(q.tries, q.lastCheck, now)) return false;
        if (!hasNotesAccess && r.itemType === "note") {
            heldNotes++;
            return false;
        }
        return true;
    });
    if (heldNotes > 0) {
        run.log(
            "warn",
            `Skipping ${heldNotes} dirty note item(s) on push for library ${libraryID} (no notes permission).`,
        );
    }

    // A child of a new item can be created only after it; if the parent
    // is held back, so is the child.
    const eligibleKeys = new Set(eligible.map((r) => r.key));
    const depthOf = new Map<string, number>();
    const blocked = async (r: AnyIDBZoteroItem): Promise<boolean> => {
        let parentKey = r.parentItem;
        let depth = 0;
        const seen = new Set([r.key]);
        while (parentKey && !seen.has(parentKey)) {
            seen.add(parentKey);
            depth++;
            const parent = await run.store.items.get([libraryID, parentKey]);
            if (!parent) break;
            if (parent.version === 0 && !eligibleKeys.has(parent.key))
                return true;
            parentKey = parent.parentItem;
        }
        depthOf.set(r.key, depth);
        return false;
    };
    const out: AnyIDBZoteroItem[] = [];
    for (const r of eligible) if (!(await blocked(r))) out.push(r);
    return out.sort(
        (a, b) =>
            (depthOf.get(a.key) ?? 0) - (depthOf.get(b.key) ?? 0) ||
            a.key.localeCompare(b.key),
    );
}

/** Deletions to upload; those in conflict wait on the user. */
export async function pendingDeletes(run: LibraryRun): Promise<string[]> {
    const { libraryID } = run;
    const logs = await run.store.syncDeleteLog
        .where("[libraryID+key]")
        .between(...run.range)
        .toArray();
    if (logs.length === 0) return [];
    const conflicts = await run.store.syncConflicts.bulkGet(
        logs.map((l): [number, string] => [libraryID, l.key]),
    );
    return logs.filter((_, i) => !conflicts[i]).map((l) => l.key);
}

/** Whether rows remain to upload. */
export async function hasUploads(run: LibraryRun): Promise<boolean> {
    return (
        (await uploadCandidates(run)).length > 0 ||
        (await pendingDeletes(run)).length > 0
    );
}
