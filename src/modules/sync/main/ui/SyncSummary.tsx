import React, { useSyncExternalStore } from "react";

import { Count } from "modules/sync/main/ui/Count";
import { summarize, syncedLibraries } from "modules/sync/main/ui/sync-summary";
import { useOverview } from "modules/sync/main/ui/use-sync-data";
import { Button } from "ui-kit/Button";
import { formatAgo, midSentence, useNow } from "ui-kit/time";

import type { LibraryOverview } from "modules/sync/main/library-overview";
import type { LibraryRow } from "modules/sync/protocol/libraries";
import type { SyncActivity } from "modules/sync/main/sync-activity";

/** What a sync would do, and the button for it. */
export const SyncSummary: React.FC<{
    sync: SyncActivity;
    overview: LibraryOverview;
    libraries: LibraryRow[];
}> = ({ sync, overview, libraries }) => {
    const { pulls } = useOverview(overview);
    const syncing = useSyncExternalStore(
        sync.running.subscribe,
        sync.running.get,
    );
    const now = useNow();
    const { title, up, down, syncedAt } = summarize(libraries, pulls, syncing);
    const busy = syncing.all || syncing.libraries.size > 0;
    return (
        <section className="zotflow-sync-summary">
            <div>
                <h3 aria-live="polite">{title}</h3>
                <div className="zotflow-sync-summary-text">
                    {up === 0 && down === 0 ? (
                        syncedAt !== "" && (
                            <span>
                                Last synced{" "}
                                {midSentence(formatAgo(syncedAt, now))}
                            </span>
                        )
                    ) : (
                        <>
                            <span>
                                <Count direction="up" count={up} /> to upload
                            </span>
                            <span>
                                <Count direction="down" count={down} /> to
                                download
                            </span>
                        </>
                    )}
                </div>
            </div>
            <Button
                main
                icon="refresh-cw"
                disabled={busy}
                onClick={() => void sync.start()}
            >
                {busy ? "Syncing" : "Sync all"}
            </Button>
        </section>
    );
};

/** The state of syncing next to the Activity Center's list of pages. */
export const SyncGlance: React.FC<{
    sync: SyncActivity;
    overview: LibraryOverview;
    place: "home" | "sidebar";
}> = ({ sync, overview, place }) => {
    const { loaded, pulls } = useOverview(overview);
    const syncing = useSyncExternalStore(
        sync.running.subscribe,
        sync.running.get,
    );
    const now = useNow();
    const { data, disconnected } = loaded;
    if (place === "home") {
        return data !== undefined && syncedLibraries(data).length > 0 ? (
            <div className="zotflow-card zotflow-sync-glance">
                <SyncSummary sync={sync} overview={overview} libraries={data} />
            </div>
        ) : disconnected ? (
            <div className="zotflow-message">
                Connect to Zotero in ZotFlow's settings first.
            </div>
        ) : null;
    }
    if (data === undefined && !disconnected) return null;
    const { syncedAt } = summarize(data ?? [], pulls, syncing);
    return (
        <div
            className={`zotflow-sync-connection ${disconnected ? "is-off" : ""}`}
        >
            <span>{disconnected ? "Not connected" : "Zotero connected"}</span>
            {!disconnected && (
                <small>
                    {syncing.all || syncing.libraries.size > 0
                        ? "Syncing"
                        : syncedAt === ""
                          ? "Never synced"
                          : `Last synced ${midSentence(formatAgo(syncedAt, now))}`}
                </small>
            )}
        </div>
    );
};
