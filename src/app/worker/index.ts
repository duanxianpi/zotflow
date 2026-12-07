import { CONNECTION_FACADES } from "app/protocol/rpc";
import { createHostFetch, installGlobalFetch } from "app/worker/fetch";
import { WorkerRuntime } from "app/worker/runtime";
import { connectionIdentity } from "modules/connection/core/identity";
import {
    createLocalZotero,
    createWebKeys,
    openConnection,
} from "modules/connection/worker";
import { Converter } from "modules/convert/worker";
import {
    createLibraryLayer,
    createSyncModesFacade,
    SyncModes,
} from "modules/library/worker";
import { createSyncLayer } from "modules/sync/worker";
import { createTasksFacade, TaskManager } from "modules/tasks/worker";
import { createWebDav } from "modules/webdav/worker";
import { cloneableDetails, ZotFlowError, ZotFlowErrorCode } from "common/error";
import { installErrorTransfer } from "app/protocol/error-transfer";
import { abortableSleep } from "common/timers";

import type {
    AppWorkerEntry,
    ConnectionApi,
    GlobalApi,
    WorkerApi,
} from "app/protocol/rpc";
import type { ConnectionPart, LayerScope, Part } from "app/worker/runtime";
import type { HostApi, LogLevel } from "app/protocol/hosts";
import type { ConnectionConfig } from "modules/connection/core/config";
import type { WebDavGlobal } from "modules/webdav/worker";

/** Global facades the composition builds; the runtime adds `runtime` itself. */
type BuiltGlobalApi = Omit<GlobalApi, "runtime">;

/**
 * The worker's composition root (architecture decision 7): the one place
 * that knows which module goes into which layer. A module that moves in
 * adds its factory call here and its facade to `app/protocol/rpc`.
 */
/** A layer's log, under one context; nobody waits for it. */
function logTo(scope: LayerScope, context: string) {
    return (
        level: LogLevel,
        message: string,
        details?: Record<string, unknown>,
    ): void => {
        void scope.host.log
            .write(level, message, context, cloneableDetails(details))
            .catch(() => {});
    };
}

/**
 * What the global layer holds for the connection layers besides its
 * facades: the settings other modules push (sync modes, WebDAV
 * credentials), which outlast a switch of connection.
 */
interface GlobalState {
    syncModes: SyncModes;
    webdav: WebDavGlobal;
}

function buildGlobal(
    scope: LayerScope,
    state: GlobalState,
): Part<BuiltGlobalApi> {
    return {
        api: {
            webKeys: createWebKeys(),
            localZotero: createLocalZotero(scope.fetch),
            webdav: state.webdav.api,
            syncModes: createSyncModesFacade(state.syncModes),
        },
        dispose() {},
    };
}

async function buildConnection(
    scope: LayerScope,
    state: GlobalState,
    config: ConnectionConfig,
): Promise<ConnectionPart<ConnectionApi, ConnectionConfig>> {
    const connection = await openConnection(config, {
        log: logTo(scope, "Connection"),
        backendLog: logTo(
            scope,
            config.backend === "web" ? "WebBackend" : "LocalBackend",
        ),
        fetch: scope.fetch,
        sleep: abortableSleep,
        onWriteRefused: () => scope.emit("connection.writeRefused", {}),
    });
    const tasks = new TaskManager(
        (info) => scope.emit("tasks.updated", info),
        logTo(scope, "Tasks"),
    );
    const library = createLibraryLayer({
        store: connection.db,
        backend: connection.backend,
        accountRow: connection.accountRow,
        modes: state.syncModes,
        changed: (change) => scope.emit("library.changed", change),
    });
    const sync = createSyncLayer({
        store: connection.db,
        backend: connection.backend,
        libraries: library.libraries,
        tasks,
        log: logTo(scope, "Sync"),
        converter: new Converter(),
        changed: (libraryIDs) => scope.emit("sync.changed", { libraryIDs }),
    });
    // Attachments (stage 6) take their WebDAV client from
    // `state.webdav.credentials()` when they need one.
    return {
        api: {
            connection: connection.facade,
            libraries: library.facade,
            sync: sync.sync,
            conflicts: sync.conflicts,
            tasks: createTasksFacade(tasks),
        },
        update(next) {
            connection.update(next);
        },
        dispose() {
            library.dispose();
            tasks.cancelAll();
            connection.dispose();
        },
    };
}

/**
 * The worker's entry, exposed over Comlink by `app/worker/entry.ts`.
 * Nothing is built until the main thread calls `start`, which also routes
 * `scope.fetch` (the worker's global, for zotero-api-client) through the
 * main thread until `stop`.
 */
export function createAppWorker(scope: { fetch: unknown }): AppWorkerEntry {
    installErrorTransfer();
    let runtime:
        | WorkerRuntime<BuiltGlobalApi, ConnectionApi, ConnectionConfig>
        | undefined;
    let restoreFetch: (() => void) | undefined;

    const started = () => {
        if (runtime === undefined) {
            throw new ZotFlowError(
                ZotFlowErrorCode.RUNTIME_NOT_READY,
                "AppWorker",
                "The worker runtime has not started",
            );
        }
        return runtime;
    };

    return {
        async start(host: HostApi) {
            if (runtime !== undefined) {
                throw new ZotFlowError(
                    ZotFlowErrorCode.RUNTIME_NOT_READY,
                    "AppWorker",
                    "The worker runtime has already started",
                );
            }
            const fetch = createHostFetch(host.net);
            restoreFetch = installGlobalFetch(scope, fetch);
            let state: GlobalState | undefined;
            runtime = await WorkerRuntime.start({
                host,
                fetch,
                buildGlobal(globalScope) {
                    state = {
                        syncModes: new SyncModes(),
                        webdav: createWebDav(
                            globalScope.fetch,
                            logTo(globalScope, "WebDav"),
                        ),
                    };
                    return buildGlobal(globalScope, state);
                },
                buildConnection(connectionScope, _global, config) {
                    if (state === undefined) {
                        throw new ZotFlowError(
                            ZotFlowErrorCode.RUNTIME_NOT_READY,
                            "AppWorker",
                            "The global layer is not built",
                        );
                    }
                    return buildConnection(connectionScope, state, config);
                },
                identify: connectionIdentity,
                connectionFacades: CONNECTION_FACADES,
            });
            return { gen: runtime.gen };
        },
        connect(config) {
            return started().connect(config);
        },
        async stop() {
            const stopping = runtime;
            runtime = undefined;
            await stopping?.stop();
            restoreFetch?.();
            restoreFetch = undefined;
        },
        get api(): WorkerApi {
            return started().api;
        },
    };
}
