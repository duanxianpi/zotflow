import type { LibraryRow } from "modules/sync/protocol/libraries";
import type { PullCount } from "modules/sync/main/library-overview";
import type { Syncing } from "modules/sync/main/running-syncs";

/** What a sync would do now, over every library that syncs. */
export interface SyncSummary {
    title: string;
    /** Changes here to upload. */
    up: number;
    /** Changes in Zotero to download. */
    down: PullCount;
    /** ISO time of the newest sync; "" when there was none. */
    syncedAt: string;
}

/** The libraries that sync: an ignored one is not shown. */
export function syncedLibraries(libraries: LibraryRow[]): LibraryRow[] {
    return libraries.filter((library) => library.mode !== "ignored");
}

export function summarize(
    libraries: LibraryRow[],
    pulls: ReadonlyMap<number, PullCount>,
    syncing: Syncing,
): SyncSummary {
    const synced = syncedLibraries(libraries);
    const up = synced.reduce((n, library) => n + library.pushCount, 0);
    const counts = synced.map((library) => pulls.get(library.id) ?? "loading");
    const down = counts.includes("loading")
        ? "loading"
        : counts.includes("error")
          ? "error"
          : counts.reduce<number>((n, count) => n + Number(count), 0);
    return {
        title: title(libraries, up, down, syncing),
        up,
        down,
        // ISO times in UTC sort as text.
        syncedAt: synced.reduce(
            (last, library) =>
                library.syncedAt > last ? library.syncedAt : last,
            "",
        ),
    };
}

function title(
    libraries: LibraryRow[],
    up: number,
    down: PullCount,
    syncing: Syncing,
): string {
    if (syncing.all) return "Syncing your libraries";
    if (syncing.libraries.size > 0) {
        const names = libraries
            .filter((library) => syncing.libraries.has(library.id))
            .map((library) => library.name);
        return names.length === 1
            ? `Syncing ${names[0]}`
            : "Syncing your libraries";
    }
    if (down === "loading") return "Checking for changes";
    if (down === "error") return "Could not reach Zotero";
    const changes = up + down;
    if (changes > 0)
        return changes === 1
            ? "1 change to sync"
            : `${changes} changes to sync`;
    return libraries.some((library) => library.conflictCount > 0)
        ? "Everything else is in sync"
        : "Everything is in sync";
}
