/** One library's retry queue: objects a sync could not finish, tried again later. */
import type { LibraryRun } from "modules/sync/worker/library-run";

/** Retry intervals for queued objects, in hours (Zotero's `_syncQueueIntervals`). */
const QUEUE_INTERVALS_H = [0.5, 1, 4, 16, 16, 16, 16, 16, 16, 16, 64];

/** Whether a queued object, tried `tries` times, is due for another try. */
export function isDue(tries: number, lastCheck: number, now: number): boolean {
    const hours =
        QUEUE_INTERVALS_H[Math.min(tries, QUEUE_INTERVALS_H.length) - 1] ?? 0;
    return now - lastCheck >= hours * 3600_000;
}

/** The queued downloads: items whose parent was missing. */
export async function queuedOrphans(run: LibraryRun) {
    const entries = await run.store.syncQueue
        .where("[libraryID+key]")
        .between(...run.range)
        .toArray();
    return entries.filter((e) => e.reason === "missing-parent");
}

/** Queued download keys whose retry is due. */
export async function dueQueueKeys(run: LibraryRun): Promise<string[]> {
    const now = run.now();
    return (await queuedOrphans(run))
        .filter((e) => isDue(e.tries, e.lastCheck, now))
        .map((e) => e.key);
}
