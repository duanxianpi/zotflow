import React, {
    useCallback,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
} from "react";

import { CountChip } from "modules/sync/main/ui/ConflictPanel";
import { useSyncData } from "modules/sync/main/ui/sync-data";
import { LoadedView } from "ui-kit/LoadedView";
import { ObsidianIcon } from "ui-kit/ObsidianIcon";

import type { LibrarySyncMode } from "modules/library/core/modes";
import type { LibraryRow } from "modules/sync/protocol/libraries";
import type { Syncing } from "modules/sync/main/running-syncs";
import type { SyncActivity } from "modules/sync/main/sync-activity";
import type { SyncDataOptions } from "modules/sync/main/ui/sync-data";

/** A library's pull count: known, being checked, or unreachable. */
type PullCount = number | "loading" | "error";

/** How a sync mode shows, and what ZotFlow does in the library in that mode. */
const MODES: Record<LibrarySyncMode, { label: string; access: string }> = {
    bidirectional: { label: "Bidirectional", access: "Read/Write" },
    readonly: { label: "Read-Only", access: "Read Only" },
    ignored: { label: "Ignored", access: "No Access" },
};

/* ================================================================ */
/*  Helpers                                                         */
/* ================================================================ */

function formatSyncTime(iso: string): string {
    if (!iso) return "Never";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return iso;
    return d.toLocaleString("en-US", {
        hour12: false,
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
    });
}

/* ================================================================ */
/*  Sub-components                                                  */
/* ================================================================ */

const LibraryTable: React.FC<{
    libraries: LibraryRow[];
    pullCounts: Map<number, PullCount>;
    onOpenConflicts?: () => void;
    syncing: Syncing;
    onSyncLibrary: (id: number) => void;
    onSyncAll: () => void;
}> = ({
    libraries,
    pullCounts,
    onOpenConflicts,
    syncing,
    onSyncLibrary,
    onSyncAll,
}) => {
    if (libraries.length === 0) {
        return (
            <div className="zotflow-sync-empty">
                <ObsidianIcon icon="info" />
                <span>
                    No libraries yet. Use "Refresh libraries" in ZotFlow's
                    settings to get them.
                </span>
            </div>
        );
    }

    return (
        <>
            <div className="zotflow-sync-actions">
                <button
                    disabled={syncing.all || syncing.libraries.size > 0}
                    onClick={onSyncAll}
                >
                    <span>{syncing.all ? "Syncing..." : "Sync All"}</span>
                </button>
            </div>
            <div className="zotflow-sync-lib-table-wrapper">
                <table className="zotflow-sync-lib-table">
                    <thead>
                        <tr>
                            <th className="zotflow-sync-col-detail">Type</th>
                            <th>Name</th>
                            <th className="zotflow-sync-col-detail">Access</th>
                            <th className="zotflow-sync-col-detail">
                                Sync Mode
                            </th>
                            <th title="Changes to upload (↑), to download (↓), and conflicts">
                                Changes
                            </th>
                            <th className="zotflow-sync-col-detail">
                                Last Synced
                            </th>
                            <th></th>
                        </tr>
                    </thead>
                    <tbody>
                        {libraries.map((lib) => {
                            const isSyncing = syncing.libraries.has(lib.id);
                            const { label, access } = MODES[lib.mode];
                            const isIgnored = lib.mode === "ignored";
                            return (
                                <tr
                                    key={lib.id}
                                    className={
                                        isIgnored
                                            ? "zotflow-sync-lib-row-ignored"
                                            : ""
                                    }
                                >
                                    <td className="zotflow-sync-col-detail">
                                        <span className="zotflow-sync-lib-type">
                                            <ObsidianIcon
                                                icon={
                                                    lib.type === "user"
                                                        ? "user"
                                                        : "users"
                                                }
                                            />
                                            <span>
                                                {lib.type === "user"
                                                    ? "Personal"
                                                    : "Group"}
                                            </span>
                                        </span>
                                    </td>
                                    <td title={`ID: ${lib.id}`}>
                                        <span>{lib.name}</span>
                                        {/* Narrow screens: the hidden columns, as one line. */}
                                        <span className="zotflow-sync-lib-sub">
                                            {[
                                                access,
                                                label,
                                                lib.syncedAt
                                                    ? formatSyncTime(
                                                          lib.syncedAt,
                                                      )
                                                    : "Never synced",
                                            ].join(" · ")}
                                        </span>
                                    </td>
                                    <td className="zotflow-sync-col-detail">
                                        <span
                                            className={
                                                lib.mode === "bidirectional"
                                                    ? "zotflow-sync-badge zotflow-sync-badge--rw"
                                                    : "zotflow-sync-badge zotflow-sync-badge--ro"
                                            }
                                        >
                                            {access}
                                        </span>
                                    </td>
                                    <td className="zotflow-sync-col-detail">
                                        <span className="zotflow-sync-mode-label">
                                            {label}
                                        </span>
                                    </td>
                                    <td>
                                        {isIgnored ? (
                                            <span className="zotflow-sync-changed-none">
                                                —
                                            </span>
                                        ) : (
                                            <span className="zotflow-sync-counts">
                                                <CountChip
                                                    direction="push"
                                                    count={lib.pushCount}
                                                    title={`${lib.pushCount} change${lib.pushCount === 1 ? "" : "s"} here to upload`}
                                                />
                                                <CountChip
                                                    direction="pull"
                                                    count={pullCounts.get(
                                                        lib.id,
                                                    )}
                                                    title={pullTitle(
                                                        pullCounts.get(lib.id),
                                                    )}
                                                />
                                                {lib.conflictCount > 0 && (
                                                    <span
                                                        className="zotflow-sync-count zotflow-sync-count--conflict is-link"
                                                        title={`${lib.conflictCount} conflict${lib.conflictCount === 1 ? "" : "s"} to resolve`}
                                                        onClick={
                                                            onOpenConflicts
                                                        }
                                                    >
                                                        <ObsidianIcon icon="git-merge" />
                                                        <span>
                                                            {lib.conflictCount}
                                                        </span>
                                                    </span>
                                                )}
                                            </span>
                                        )}
                                    </td>
                                    <td className="zotflow-sync-time-cell zotflow-sync-col-detail">
                                        {lib.syncedAt
                                            ? formatSyncTime(lib.syncedAt)
                                            : "Never"}
                                    </td>
                                    <td>
                                        <button
                                            disabled={
                                                syncing.all ||
                                                isSyncing ||
                                                isIgnored
                                            }
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                onSyncLibrary(lib.id);
                                            }}
                                            title={
                                                isIgnored
                                                    ? "Library is set to Ignored"
                                                    : `Sync ${lib.name}`
                                            }
                                        >
                                            {isSyncing ? "Syncing..." : "Sync"}
                                        </button>
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
        </>
    );
};

function pullTitle(count: PullCount | undefined): string {
    if (count === "loading") return "Checking Zotero for changes…";
    if (count === "error" || count === undefined)
        return "Could not reach Zotero";
    return `${count} change${count === 1 ? "" : "s"} in Zotero to download`;
}

/* ================================================================ */
/*  Main SyncView                                                   */
/* ================================================================ */

/** React component showing library sync controls. */
export const SyncView: React.FC<{
    sync: SyncActivity;
    /** Switches the Activity Center to its Conflicts tab. */
    onOpenConflicts?: () => void;
}> = ({ sync, onOpenConflicts }) => {
    const [pullCounts, setPullCounts] = useState<Map<number, PullCount>>(
        new Map(),
    );
    const syncing = useSyncExternalStore(
        sync.running.subscribe,
        sync.running.get,
    );

    // Ask Zotero what each library would download (one versions request each).
    // A check started later replaces this one: its answers are dropped.
    const lastCheck = useRef(0);
    const checkRemote = useCallback(
        async (libs: LibraryRow[]) => {
            const check = ++lastCheck.current;
            const active = libs.filter((l) => l.mode !== "ignored");
            setPullCounts(new Map(active.map((l) => [l.id, "loading"])));
            await Promise.all(
                active.map(async (lib) => {
                    let count: PullCount;
                    try {
                        count = await sync.sync.countRemoteChanges(lib.id);
                    } catch (e) {
                        sync.log.log(
                            "warn",
                            `Could not check ${lib.name} for remote changes`,
                            "SyncView",
                            e,
                        );
                        count = "error";
                    }
                    if (check !== lastCheck.current) return;
                    setPullCounts((prev) => new Map(prev).set(lib.id, count));
                }),
            );
        },
        [sync],
    );

    // Local state only: libraries, push and conflict counts. Zotero is asked
    // only after a sync, a change of mode or on a new connection: nothing
    // else changes what a sync would download.
    const options = useMemo(
        (): SyncDataOptions<LibraryRow[]> => ({
            what: "the libraries",
            read: (from) => from.sync.libraries(),
            onRemote: (libraries) => void checkRemote(libraries),
        }),
        [checkRemote],
    );
    const { loaded, refresh } = useSyncData(sync, options);

    const conflictTotal = (loaded.data ?? []).reduce(
        (n, l) => n + l.conflictCount,
        0,
    );

    return (
        <div className="zotflow-sync-view">
            <LoadedView
                loaded={loaded}
                what={options.what}
                retry={() => void refresh({ remote: true })}
            >
                {(libraries) => (
                    <div className="zotflow-sync-controls">
                        <span className="zotflow-sync-section-header">
                            Sync Libraries
                        </span>
                        <LibraryTable
                            libraries={libraries}
                            pullCounts={pullCounts}
                            onOpenConflicts={onOpenConflicts}
                            syncing={syncing}
                            onSyncLibrary={(id) => void sync.start(id)}
                            onSyncAll={() => void sync.start()}
                        />
                    </div>
                )}
            </LoadedView>
            {conflictTotal > 0 && (
                <div className="zotflow-sync-conflict-callout">
                    <ObsidianIcon icon="git-merge" />
                    <span>
                        {conflictTotal} conflict{conflictTotal === 1 ? "" : "s"}{" "}
                        {conflictTotal === 1 ? "waits" : "wait"} for you.
                        Nothing in conflict is uploaded until you resolve it.
                    </span>
                    <button onClick={onOpenConflicts}>Review conflicts</button>
                </div>
            )}
        </div>
    );
};
