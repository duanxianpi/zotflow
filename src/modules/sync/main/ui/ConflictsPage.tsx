import React, {
    useCallback,
    useLayoutEffect,
    useState,
    useSyncExternalStore,
} from "react";

import { ConflictDetail } from "modules/sync/main/ui/ConflictDetail";
import { ConflictList } from "modules/sync/main/ui/ConflictList";
import { resolutionOf } from "modules/sync/main/ui/conflict-outcome";
import { useSyncData } from "modules/sync/main/ui/use-sync-data";
import { groupConflicts } from "modules/sync/main/conflict-entries";
import { resolveConflict } from "modules/sync/main/resolve-conflict";
import { Button, IconButton } from "ui-kit/Button";
import { LoadedView } from "ui-kit/LoadedView";
import { Bar, Page, usePageFrame, useUp } from "ui-kit/Page";
import { useFits } from "ui-kit/use-fits";

import type { ConflictEntry } from "modules/sync/main/conflict-entries";
import type { ConflictSelection } from "modules/sync/main/conflict-selection";
import type { SyncActivity } from "modules/sync/main/sync-activity";
import type { SyncDataOptions } from "modules/sync/main/sync-data";

/** From this size on, the list is next to the open conflict. */
const TWO_PANES = { width: 864, height: 480 };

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
            entries: groupConflicts(
                conflicts,
                libraries.map((l) => l.id),
            ),
            libraryNames: new Map(libraries.map((l) => [l.id, l.name])),
        };
    },
};

const NO_CONFLICTS: Conflicts = { entries: [], libraryNames: new Map() };

/** No conflicts; after the last was resolved, the sync that sends it. */
const NoConflicts: React.FC<{ sync: SyncActivity; resolved: boolean }> = ({
    sync,
    resolved,
}) => {
    const syncing = useSyncExternalStore(
        sync.running.subscribe,
        sync.running.get,
    );
    return resolved ? (
        <div className="zotflow-message">
            All conflicts resolved. Sync to send the result to Zotero.
            <Button
                main
                disabled={syncing.all}
                onClick={() => void sync.start()}
            >
                {syncing.all ? "Syncing" : "Sync now"}
            </Button>
        </div>
    ) : (
        <div className="zotflow-message">No conflicts. Both sides agree.</div>
    );
};

/**
 * The Conflicts page: every conflict, resolved one by one. The list and the
 * open conflict next to each other, or one after the other.
 */
export const ConflictsPage: React.FC<{
    sync: SyncActivity;
    selection: ConflictSelection;
}> = ({ sync, selection }) => {
    const { loaded, refresh } = useSyncData(sync, CONFLICTS);
    const { selected, resolving } = useSyncExternalStore(
        selection.subscribe,
        selection.get,
    );
    const { close } = usePageFrame();
    const [ref, twoPanes] = useFits(TWO_PANES.width, TWO_PANES.height);
    const [resolved, setResolved] = useState(false);
    const { entries, libraryNames } = loaded.data ?? NO_CONFLICTS;

    useLayoutEffect(() => {
        if (loaded.data) selection.update(loaded.data.entries);
    }, [selection, loaded.data]);

    const at = entries.findIndex((entry) => entry.id === selected);
    const toList = useCallback(() => selection.select(null), [selection]);
    useUp(twoPanes === false && at >= 0 ? toList : undefined);

    const resolve = async (entry: ConflictEntry) => {
        const action = resolutionOf(selection.choiceFor(entry));
        if (!action) return;
        const done = await selection.resolve(entry, () =>
            // Resolving a group member resolves the whole group.
            resolveConflict(sync, entry.primary, action, refresh),
        );
        if (done) setResolved(true);
    };

    const state = (
        <LoadedView
            loaded={loaded}
            what={CONFLICTS.what}
            retry={() => void refresh()}
        >
            {() => null}
        </LoadedView>
    );
    const list = (id?: string) => (
        <ConflictList
            entries={entries}
            libraryNames={libraryNames}
            selected={id}
            onSelect={selection.select}
        />
    );
    const detail = (entry: ConflictEntry) => (
        <ConflictDetail
            // Scrolled to its top, and nothing unfolded.
            key={entry.id}
            entry={entry}
            libraryName={libraryNames.get(entry.primary.libraryID)}
            titled={!twoPanes}
            choice={selection.choiceFor(entry)}
            onChoose={(change) => selection.choose(entry, change)}
            onResolve={() => void resolve(entry)}
            resolving={resolving}
            onExplain={() => sync.explain(entry.primary)}
        />
    );

    const current = entries[at] ?? (twoPanes ? entries[0] : undefined);
    let content: React.ReactNode;
    if (entries.length === 0) {
        content = (
            <Page title="Conflicts">
                {state}
                {/* After a failed read, "no conflicts" may be out of date. */}
                {loaded.data && loaded.error === undefined && (
                    <NoConflicts sync={sync} resolved={resolved} />
                )}
            </Page>
        );
    } else if (twoPanes && current) {
        content = (
            <>
                <div className="zotflow-pane zotflow-conflict-list-pane">
                    <Bar title="Conflicts" />
                    <div className="zotflow-scroll">
                        {state}
                        {list(current.id)}
                    </div>
                </div>
                <div className="zotflow-pane">
                    <Bar title={current.title} close={close} />
                    {detail(current)}
                </div>
            </>
        );
    } else if (current) {
        content = (
            <div className="zotflow-pane is-in">
                <Bar back={{ label: "Conflicts", go: toList }} close={close}>
                    <div className="zotflow-conflict-step">
                        <IconButton
                            icon="chevron-left"
                            label="Previous conflict"
                            disabled={at === 0}
                            onClick={() =>
                                selection.select(entries[at - 1]!.id)
                            }
                        />
                        {at + 1} of {entries.length}
                        <IconButton
                            icon="chevron-right"
                            label="Next conflict"
                            disabled={at === entries.length - 1}
                            onClick={() =>
                                selection.select(entries[at + 1]!.id)
                            }
                        />
                    </div>
                </Bar>
                {loaded.error !== undefined && state}
                {detail(current)}
            </div>
        );
    } else {
        content = (
            <Page title="Conflicts">
                {state}
                {list()}
            </Page>
        );
    }
    return (
        <div
            ref={ref}
            className={`zotflow-conflict-page ${twoPanes && entries.length > 0 ? "has-list" : ""}`}
        >
            {twoPanes !== undefined && content}
        </div>
    );
};
