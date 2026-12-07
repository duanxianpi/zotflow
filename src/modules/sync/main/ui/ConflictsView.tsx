import { Platform } from "obsidian";
import React, { useCallback, useState, useSyncExternalStore } from "react";

import {
    ConflictPanel,
    groupConflicts,
} from "modules/sync/main/ui/ConflictPanel";
import { resolveConflict } from "modules/sync/main/resolve-conflict";
import { useSyncData } from "modules/sync/main/ui/sync-data";
import { LoadedView } from "ui-kit/LoadedView";
import { ObsidianIcon } from "ui-kit/ObsidianIcon";

import type {
    ConflictItemInfo,
    ConflictResolution,
} from "modules/sync/protocol/conflicts";
import type { ConflictEntry } from "modules/sync/main/ui/ConflictPanel";
import type { SyncActivity } from "modules/sync/main/sync-activity";
import type { SyncDataOptions } from "modules/sync/main/ui/sync-data";

const COUNT: SyncDataOptions<number> = {
    what: "the number of conflicts",
    read: async (sync) => (await sync.sync.pendingWork()).conflictCount,
};

/** The Conflicts tab's badge: how many conflicts wait, kept current. */
export function useConflictCount(sync: SyncActivity): number {
    return useSyncData(sync, COUNT).loaded.data ?? 0;
}

interface Conflicts {
    entries: ConflictEntry[];
    libraryNames: Map<number, string>;
}

const CONFLICTS: SyncDataOptions<Conflicts> = {
    what: "the conflicts",
    async read(sync) {
        const [conflicts, libraries] = await Promise.all([
            sync.conflicts.list(),
            sync.sync.libraries(),
        ]);
        return {
            entries: groupConflicts(conflicts),
            libraryNames: new Map(libraries.map((l) => [l.id, l.name])),
        };
    },
};

const NO_ENTRIES: ConflictEntry[] = [];

/**
 * Which conflict to show after a reload: the same one if it is still there;
 * else the one that took its place (a resolution), else the first. A phone
 * starts from the list, and goes back to it after a resolution.
 */
function nextSelection(
    previous: ConflictEntry[],
    selected: string | null,
    entries: ConflictEntry[],
): string | null {
    if (selected !== null && entries.some((e) => e.id === selected)) {
        return selected;
    }
    if (Platform.isPhone) return null;
    const position = previous.findIndex((e) => e.id === selected);
    if (position >= 0) {
        return entries[Math.min(position, entries.length - 1)]?.id ?? null;
    }
    return entries[0]?.id ?? null;
}

/** The Conflicts page: every conflict, resolved one by one. */
export const ConflictsView: React.FC<{ sync: SyncActivity }> = ({ sync }) => {
    const { loaded, refresh } = useSyncData(sync, CONFLICTS);
    const syncing = useSyncExternalStore(
        sync.running.subscribe,
        sync.running.get,
    );
    const [hasResolvedConflicts, setHasResolvedConflicts] = useState(false);
    const [shown, setShown] = useState<{
        entries: ConflictEntry[];
        selected: string | null;
    }>({ entries: NO_ENTRIES, selected: null });
    // The list was read again: select in it before anything is drawn.
    const entries = loaded.data?.entries ?? NO_ENTRIES;
    if (entries !== shown.entries) {
        setShown({
            entries,
            selected: nextSelection(shown.entries, shown.selected, entries),
        });
    }

    const handleResolve = useCallback(
        async (entry: ConflictItemInfo, action: ConflictResolution) => {
            // Resolving a group member resolves the whole group; the reload
            // moves on to the conflict that took its place.
            if (await resolveConflict(sync, entry, action, refresh))
                setHasResolvedConflicts(true);
        },
        [sync, refresh],
    );

    return (
        <div className="zotflow-sync-view zotflow-conflicts-view">
            <LoadedView
                loaded={loaded}
                what={CONFLICTS.what}
                retry={() => void refresh()}
            >
                {({ libraryNames }) =>
                    // After a failed read, "no conflicts" may be out of date.
                    (loaded.error === undefined || entries.length > 0) && (
                        <ConflictPanel
                            entries={entries}
                            libraryNames={libraryNames}
                            selectedKey={shown.selected}
                            onSelect={(selected) =>
                                setShown((prev) => ({ ...prev, selected }))
                            }
                            onResolve={handleResolve}
                            onExplain={(entry) => sync.explain(entry)}
                        />
                    )
                }
            </LoadedView>
            {hasResolvedConflicts &&
                loaded.data !== undefined &&
                entries.length === 0 && (
                    <div className="zotflow-sync-reminder">
                        <ObsidianIcon icon="info" />
                        <span>
                            All conflicts resolved. Sync to send the result to
                            Zotero.
                        </span>
                        <button
                            className="mod-cta"
                            disabled={syncing.all}
                            onClick={() => void sync.start()}
                        >
                            {syncing.all ? "Syncing..." : "Sync now"}
                        </button>
                    </div>
                )}
        </div>
    );
};
