import { Platform } from "obsidian";
import React, { useState, useEffect, useCallback, useRef } from "react";

import { ConflictPanel, groupConflicts } from "modules/sync/main/ConflictPanel";
import { ObsidianIcon } from "ui-kit/ObsidianIcon";

import type {
    ConflictItemInfo,
    ConflictResolution,
} from "modules/sync/contracts/conflicts";
import type { ConflictEntry } from "modules/sync/main/ConflictPanel";
import type { SyncActivity } from "modules/sync/main/sync-activity";

const RESOLVED_LABEL: Record<ConflictResolution, string> = {
    "keep-local": "kept local",
    "accept-remote": "accepted remote",
    "keep-local-copy": "kept local, all fields",
    "accept-remote-copy": "accepted remote, all fields",
};

/** The Conflicts tab's badge: how many conflicts wait, kept current. */
export function useConflictCount(sync: SyncActivity): number {
    const [count, setCount] = useState(0);
    useEffect(() => {
        let live = true;
        const load = async () => {
            try {
                const list = await sync.conflicts.list();
                if (live) setCount(groupConflicts(list).length);
            } catch (e) {
                if (live) setCount(0);
                sync.log.log("debug", "Failed to count conflicts", "Sync", e);
            }
        };
        void load();
        const subscription = sync.onUpdate(() => void load());
        return () => {
            live = false;
            subscription.dispose();
        };
    }, [sync]);
    return count;
}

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
    const [conflicts, setConflicts] = useState<ConflictItemInfo[]>([]);
    const [libraryNames, setLibraryNames] = useState<Map<number, string>>(
        new Map(),
    );
    const [selectedConflict, setSelectedConflict] = useState<string | null>(
        null,
    );
    const [loading, setLoading] = useState(true);
    const [hasResolvedConflicts, setHasResolvedConflicts] = useState(false);
    const [syncing, setSyncing] = useState(false);
    // What is shown now, for the next reload's selection.
    const shown = useRef<{ entries: ConflictEntry[]; selected: string | null }>(
        { entries: [], selected: null },
    );
    shown.current.selected = selectedConflict;

    const refresh = useCallback(async () => {
        try {
            const [conf, libs] = await Promise.all([
                sync.conflicts.list(),
                sync.sync.libraries(),
            ]);
            setLibraryNames(new Map(libs.map((l) => [l.id, l.name])));
            const entries = groupConflicts(conf);
            const { entries: previous, selected } = shown.current;
            shown.current = {
                entries,
                selected: nextSelection(previous, selected, entries),
            };
            setConflicts(conf);
            setSelectedConflict(shown.current.selected);
        } catch (e) {
            sync.log.log(
                "error",
                "Failed to load conflicts",
                "ConflictsView",
                e,
            );
        } finally {
            setLoading(false);
        }
    }, [sync]);

    useEffect(() => {
        void refresh();
    }, [refresh]);

    // A sync can raise or settle conflicts; a resolution settles them.
    useEffect(() => {
        const subscription = sync.onUpdate(() => void refresh());
        return () => subscription.dispose();
    }, [sync, refresh]);

    const handleResolve = useCallback(
        async (entry: ConflictItemInfo, action: ConflictResolution) => {
            const { libraryID, key } = entry;
            try {
                await sync.conflicts.resolve(libraryID, key, action);
                sync.log.log(
                    "info",
                    `Conflict resolved (${action}): ${key}`,
                    "ConflictsView",
                );
                sync.notify.notify(
                    "success",
                    `Conflict resolved: ${RESOLVED_LABEL[action]}.`,
                );
                setHasResolvedConflicts(true);
                // Resolving a group member resolves the whole group; the
                // reload moves on to the conflict that took its place.
                await refresh();
            } catch (e) {
                sync.log.log(
                    "error",
                    "Conflict resolution failed",
                    "ConflictsView",
                    e,
                );
                sync.notify.notify("error", "Failed to resolve conflict.");
            }
        },
        [sync, refresh],
    );

    const handleSync = useCallback(async () => {
        setSyncing(true);
        try {
            await sync.start();
            sync.notify.notify("success", "Sync started.");
        } catch (e) {
            sync.log.log("error", "Sync all failed", "ConflictsView", e);
            sync.notify.notify("error", "Sync failed.");
        } finally {
            setSyncing(false);
        }
    }, [sync]);

    if (loading) {
        return (
            <div className="zotflow-sync-view">
                <div className="zotflow-sync-empty">
                    <ObsidianIcon icon="loader" className="zotflow-spin" />
                    <span>Loading...</span>
                </div>
            </div>
        );
    }

    return (
        <div className="zotflow-sync-view zotflow-conflicts-view">
            <ConflictPanel
                entries={groupConflicts(conflicts)}
                libraryNames={libraryNames}
                selectedKey={selectedConflict}
                onSelect={setSelectedConflict}
                onResolve={handleResolve}
                onExplain={(entry) => sync.explain(entry)}
            />
            {hasResolvedConflicts && conflicts.length === 0 && (
                <div className="zotflow-sync-reminder">
                    <ObsidianIcon icon="info" />
                    <span>
                        All conflicts resolved. Sync to send the result to
                        Zotero.
                    </span>
                    <button
                        className="mod-cta"
                        disabled={syncing}
                        onClick={() => void handleSync()}
                    >
                        Sync now
                    </button>
                </div>
            )}
        </div>
    );
};
