import { ZotFlowError, ZotFlowErrorCode } from "common/error";
import { Listeners } from "common/listeners";
import {
    countLocalChanges,
    libraryRows,
    storeAccount,
} from "modules/sync/worker/account";
import { ConflictResolver } from "modules/sync/worker/conflict";
import { LibraryModes } from "modules/sync/worker/library";
import { SyncEngine } from "modules/sync/worker/sync";
import { SyncTask } from "modules/sync/worker/sync-task";

import type { Backend } from "modules/backend/worker";
import type { Converter } from "modules/convert/worker";
import type { AnyIDBZoteroItem } from "modules/store/contracts/db-schema";
import type { ZotFlowDB } from "modules/store/worker";
import type { ConflictsFacade, SyncFacade } from "modules/sync/contracts/api";
import type { LibrarySyncMode } from "modules/sync/contracts/sync";
import type { TaskManager } from "modules/tasks/worker";
import type { SyncLog } from "modules/sync/worker/sync";
import type { AfterSync } from "modules/sync/worker/sync-task";

export {
    countLocalChanges,
    libraryRows,
    storeAccount,
} from "modules/sync/worker/account";
export { ConflictResolver } from "modules/sync/worker/conflict";
export type { ConflictResolverDeps } from "modules/sync/worker/conflict";
export { LibraryModes } from "modules/sync/worker/library";
export { SyncEngine } from "modules/sync/worker/sync";
export type {
    SyncEngineDeps,
    SyncEngineOptions,
    SyncLog,
} from "modules/sync/worker/sync";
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
    /** The key the account row is stored under: the raw API key on the Web (1.x). */
    accountKey: () => string;
    /** Each library's sync mode, from the main thread's settings. */
    modes: Readonly<Record<string, LibrarySyncMode>>;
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
    /** Take the modes the main thread sent with a new config. */
    setModes(modes: Readonly<Record<string, LibrarySyncMode>>): void;
}

/** Build the sync layer of one connection. */
export function createSyncLayer(deps: SyncLayerDeps): SyncLayer {
    const { store, backend, log } = deps;
    let modes = deps.modes;
    const listenerError = (message: string, error: unknown) =>
        log("error", message, { error });
    const afterSync = new Listeners<AfterSync>(listenerError);
    const itemsRemoved = new Listeners<ItemsRemoved>(listenerError);
    const onItemsRemoved = (libraryID: number, rows: AnyIDBZoteroItem[]) =>
        itemsRemoved.run({ libraryID, rows });

    const libraries = new LibraryModes(modes, () =>
        store.keys.get(deps.accountKey()),
    );
    const engine = new SyncEngine({
        store,
        backend,
        libraries,
        log,
        onItemsRemoved,
    });
    const resolver = new ConflictResolver({
        store,
        log,
        converter: deps.converter,
        onItemsRemoved,
        onChanged: (libraryID) => deps.changed([libraryID]),
    });

    const refreshAccount = async (signal?: AbortSignal) => {
        const facts = await backend.account(signal);
        return storeAccount(store, deps.accountKey(), facts);
    };
    const ensureAccount = async (signal: AbortSignal) => {
        if ((await store.keys.get(deps.accountKey())) === undefined) {
            await refreshAccount(signal);
        }
    };
    afterSync.add(({ result }) => {
        const libraryIDs = [
            ...new Set(result.changedItems.map((i) => i.libraryID)),
        ];
        if (libraryIDs.length > 0) deps.changed(libraryIDs);
    });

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
                            ensureAccount,
                        ),
                );
            },
            async refreshAccount() {
                const row = await refreshAccount();
                return {
                    userID: row.userID,
                    username: row.username,
                    displayName: row.displayName,
                    libraryIDs: [...row.joinedGroups, row.userID],
                };
            },
            async libraries() {
                return libraryRows(
                    store,
                    await store.keys.get(deps.accountKey()),
                    modes,
                );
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
                return engine.countRemoteChanges(library.type, libraryID);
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
            snapshot: () => libraries.snapshot(),
        },
        conflicts: {
            list: () => resolver.getItemConflicts(),
            resolve: (libraryID, key, action, merged) =>
                resolver.resolveItemConflict(libraryID, key, action, merged),
            resolveAll: (action) => resolver.resolveAllItemConflicts(action),
        },
        afterSync,
        itemsRemoved,
        setModes(next) {
            modes = next;
            libraries.setModes(next);
        },
    };
}
