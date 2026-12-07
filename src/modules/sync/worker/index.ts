import { ZotFlowError, ZotFlowErrorCode } from "common/error";
import { Listeners } from "common/listeners";
import { ConflictResolver } from "modules/sync/worker/conflict";
import { countLocalChanges } from "modules/sync/worker/local-changes";
import { SyncEngine } from "modules/sync/worker/sync";
import { SyncTask } from "modules/sync/worker/sync-task";

import type { Backend } from "modules/backend/worker";
import type { Converter } from "modules/convert/worker";
import type { Libraries } from "modules/library/worker";
import type { AnyIDBZoteroItem } from "modules/store/core/schema";
import type { ZotFlowDB } from "modules/store/worker";
import type { LibraryRow } from "modules/sync/protocol/libraries";
import type { ConflictsFacade, SyncFacade } from "modules/sync/protocol/rpc";
import type { TaskManager } from "modules/tasks/worker";
import type { SyncLog } from "modules/sync/worker/library-run";
import type { AfterSync } from "modules/sync/worker/sync-task";

export { ConflictResolver } from "modules/sync/worker/conflict";
export type { ConflictResolverDeps } from "modules/sync/worker/conflict";
export { SyncEngine } from "modules/sync/worker/sync";
export type {
    SyncEngineDeps,
    SyncEngineOptions,
} from "modules/sync/worker/sync";
export type { SyncLog } from "modules/sync/worker/library-run";
export { noteBearingItems, SyncTask } from "modules/sync/worker/sync-task";
export type { AfterSync } from "modules/sync/worker/sync-task";

/** Rows a sync or a resolution removed, after the transaction. */
export interface ItemsRemoved {
    libraryID: number;
    rows: AnyIDBZoteroItem[];
}

export interface SyncLayerDeps {
    store: ZotFlowDB;
    backend: Backend;
    /** The account's libraries: which there are, and how each syncs. */
    libraries: Libraries;
    tasks: TaskManager;
    log: SyncLog;
    /** Shows note HTML as Markdown in conflicts. */
    converter?: Converter;
    /** Raise `sync.changed`. */
    changed: (libraryIDs: number[]) => void;
}

/** Sync for one connection: its facades, and the seams other modules hook into. */
export interface SyncLayer {
    sync: SyncFacade;
    conflicts: ConflictsFacade;
    /** After every sync that was not cancelled (source notes, stage 7). */
    afterSync: Listeners<AfterSync>;
    /** After a sync or a resolution removed items (their files, stage 6). */
    itemsRemoved: Listeners<ItemsRemoved>;
}

/** Build the sync layer of one connection. */
export function createSyncLayer(deps: SyncLayerDeps): SyncLayer {
    const { store, backend, libraries, log } = deps;
    const listenerError = (message: string, error: unknown) =>
        log("error", message, { error });
    const afterSync = new Listeners<AfterSync>(listenerError);
    const itemsRemoved = new Listeners<ItemsRemoved>(listenerError);
    const onItemsRemoved = (libraryID: number, rows: AnyIDBZoteroItem[]) =>
        itemsRemoved.run({ libraryID, rows });

    const onChanged = (libraryID: number) => deps.changed([libraryID]);
    const engine = new SyncEngine({
        store,
        backend,
        libraries,
        log,
        onItemsRemoved,
        onChanged,
    });
    const resolver = new ConflictResolver({
        store,
        log,
        converter: deps.converter,
        onItemsRemoved,
        onChanged,
    });

    // Every sync starts with what the account may use now: groups joined or
    // left, names and the key's access change on the server only.
    const beforeSync = async (signal: AbortSignal) => {
        // Offline, the engine says so itself.
        if (backend.kind === "web" && !navigator.onLine) return;
        await libraries.refresh(signal);
    };

    return {
        sync: {
            sync(libraryID) {
                const scope =
                    libraryID === undefined
                        ? "Sync"
                        : `Sync of library ${libraryID}`;
                return deps.tasks.startOnce(
                    scope,
                    () =>
                        new SyncTask(
                            log,
                            store,
                            engine,
                            afterSync,
                            libraryID,
                            beforeSync,
                        ),
                );
            },
            async libraries() {
                const rows: LibraryRow[] = [];
                for (const library of await libraries.list()) {
                    const stored = await store.libraries.get(library.id);
                    rows.push({
                        ...library,
                        syncedAt: stored?.syncedAt ?? "",
                        ...(await countLocalChanges(store, library.id)),
                    });
                }
                return rows;
            },
            async countRemoteChanges(libraryID) {
                const library = await store.libraries.get(libraryID);
                if (library === undefined) {
                    throw new ZotFlowError(
                        ZotFlowErrorCode.RESOURCE_MISSING,
                        "SyncFacade",
                        `Library ${libraryID} is not stored`,
                    );
                }
                return engine.countRemoteChanges({
                    type: library.type,
                    id: libraryID,
                });
            },
            async pendingWork() {
                const total = { pushCount: 0, conflictCount: 0 };
                for (const id of await store.libraries
                    .toCollection()
                    .primaryKeys()) {
                    const counts = await countLocalChanges(store, id);
                    total.pushCount += counts.pushCount;
                    total.conflictCount += counts.conflictCount;
                }
                return total;
            },
        },
        conflicts: {
            list: () => resolver.getItemConflicts(),
            resolve: (shown, action, merged) =>
                resolver.resolveItemConflict(shown, action, merged),
            resolveAll: (action) => resolver.resolveAllItemConflicts(action),
        },
        afterSync,
        itemsRemoved,
    };
}
