import React, { useSyncExternalStore } from "react";

import { Count } from "modules/sync/main/ui/Count";
import { SyncSummary } from "modules/sync/main/ui/SyncSummary";
import { syncedLibraries } from "modules/sync/main/ui/sync-summary";
import { useOverview } from "modules/sync/main/ui/use-sync-data";
import { Button } from "ui-kit/Button";
import { LoadedView } from "ui-kit/LoadedView";
import { ObsidianIcon } from "ui-kit/ObsidianIcon";
import { Page } from "ui-kit/Page";
import { formatAgo, midSentence, useNow } from "ui-kit/time";

import type {
    LibraryOverview,
    PullCount,
} from "modules/sync/main/library-overview";
import type { LibraryRow } from "modules/sync/protocol/libraries";
import type { SyncActivity } from "modules/sync/main/sync-activity";

const changes = (n: number) => `${n} ${n === 1 ? "change" : "changes"}`;

function pullTitle(count: PullCount | undefined): string {
    if (count === "loading" || count === undefined)
        return "Checking Zotero for changes";
    if (count === "error") return "Could not reach Zotero";
    return `${changes(count)} in Zotero to download`;
}

/** One library: a row of a table where there is room, else two or three lines. */
const Library: React.FC<{
    library: LibraryRow;
    pull: PullCount | undefined;
    now: number;
    syncing: boolean;
    /** It syncs, or every library does. */
    busy: boolean;
    onSync: () => void;
}> = ({ library, pull, now, syncing, busy, onSync }) => {
    const { name, conflictCount, pushCount } = library;
    const readOnly = library.mode === "readonly";
    const synced = formatAgo(library.syncedAt, now);
    const line =
        synced === "" ? "Never synced" : `Synced ${midSentence(synced)}`;
    return (
        <div role="row" className="zotflow-sync-library">
            <span role="cell" className="zotflow-sync-library-name">
                <ObsidianIcon
                    icon={library.type === "user" ? "user" : "users"}
                />
                <span>
                    {name}
                    <small>
                        {readOnly
                            ? `Read only, ${line.charAt(0).toLowerCase()}${line.slice(1)}`
                            : line}
                    </small>
                </span>
            </span>
            <span role="cell" className="zotflow-sync-library-detail">
                {readOnly ? "Read only" : "Read and write"}
            </span>
            <span role="cell" className="zotflow-sync-library-changes">
                <Count
                    direction="up"
                    count={pushCount}
                    title={`${changes(pushCount)} here to upload`}
                />
                <Count direction="down" count={pull} title={pullTitle(pull)} />
                {conflictCount > 0 && (
                    <span
                        className="zotflow-sync-count is-conflict"
                        title={
                            conflictCount === 1
                                ? "1 conflict"
                                : `${conflictCount} conflicts`
                        }
                    >
                        <ObsidianIcon icon="git-merge" />
                        {conflictCount}
                    </span>
                )}
            </span>
            <span role="cell" className="zotflow-sync-library-detail">
                {synced || "Never"}
            </span>
            <span role="cell" className="zotflow-sync-library-do">
                <Button
                    aria-label={`Sync ${name}`}
                    disabled={busy}
                    onClick={onSync}
                >
                    {syncing ? "Syncing" : "Sync"}
                </Button>
            </span>
        </div>
    );
};

const Libraries: React.FC<{
    sync: SyncActivity;
    overview: LibraryOverview;
    libraries: LibraryRow[];
    openConflicts: () => void;
}> = ({ sync, overview, libraries, openConflicts }) => {
    const { pulls } = useOverview(overview);
    const syncing = useSyncExternalStore(
        sync.running.subscribe,
        sync.running.get,
    );
    const now = useNow();
    const shown = syncedLibraries(libraries);
    // An ignored library's conflicts wait on the Conflicts page too.
    const conflicts = libraries.reduce((n, l) => n + l.conflictCount, 0);
    return (
        <>
            {conflicts > 0 && (
                <button
                    type="button"
                    className="zotflow-sync-review"
                    onClick={openConflicts}
                >
                    <ObsidianIcon icon="git-merge" />
                    <span className="zotflow-sync-review-text">
                        {conflicts === 1
                            ? "1 conflict needs"
                            : `${conflicts} conflicts need`}{" "}
                        your decision
                    </span>
                    Review
                    <ObsidianIcon
                        icon="chevron-right"
                        className="zotflow-sync-review-go"
                    />
                </button>
            )}
            {shown.length === 0 ? (
                <div className="zotflow-message">
                    {libraries.length === 0
                        ? `No libraries yet. Use "Refresh libraries" in ZotFlow's settings to get them.`
                        : "No libraries to sync. Choose which ones sync in ZotFlow's settings."}
                </div>
            ) : (
                <>
                    <SyncSummary
                        sync={sync}
                        overview={overview}
                        libraries={libraries}
                    />
                    <div
                        role="table"
                        aria-label="Libraries"
                        className="zotflow-card zotflow-sync-libraries"
                    >
                        <div
                            role="row"
                            className="zotflow-sync-library zotflow-sync-library-head"
                        >
                            <span role="columnheader">Library</span>
                            <span role="columnheader">Access</span>
                            <span role="columnheader">Changes</span>
                            <span role="columnheader">Last synced</span>
                            <span role="columnheader" aria-label="Sync" />
                        </div>
                        {shown.map((library) => (
                            <Library
                                key={library.id}
                                library={library}
                                pull={pulls.get(library.id)}
                                now={now}
                                syncing={syncing.libraries.has(library.id)}
                                busy={
                                    syncing.all ||
                                    syncing.libraries.has(library.id)
                                }
                                onSync={() => void sync.start(library.id)}
                            />
                        ))}
                    </div>
                </>
            )}
        </>
    );
};

/** The Sync page: what a sync would do, and every library that syncs. */
export const SyncPage: React.FC<{
    sync: SyncActivity;
    overview: LibraryOverview;
    openConflicts: () => void;
}> = ({ sync, overview, openConflicts }) => {
    const { loaded } = useOverview(overview);
    return (
        <Page title="Sync">
            <LoadedView
                loaded={loaded}
                what="the libraries"
                retry={() => void overview.rows.refresh({ remote: true })}
            >
                {(libraries) => (
                    <Libraries
                        sync={sync}
                        overview={overview}
                        libraries={libraries}
                        openConflicts={openConflicts}
                    />
                )}
            </LoadedView>
        </Page>
    );
};
