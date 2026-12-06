import { CONNECTION_FACADES } from "app/contracts/worker-api";
import { createHostFetch, installGlobalFetch } from "app/worker/fetch";
import { WorkerRuntime } from "app/worker/runtime";
import { connectionIdentity } from "connection/rules/identity";
import { createWebKeys, openConnection } from "connection/worker";
import { createWebDavFacade, WebDavClient } from "webdav/worker";
import { ZotFlowError, ZotFlowErrorCode } from "shared/error";
import { installErrorTransfer } from "shared/rpc";

import type {
    AppWorkerEntry,
    ConnectionApi,
    GlobalApi,
    WorkerApi,
} from "app/contracts/worker-api";
import type { ConnectionPart, LayerScope, Part } from "app/worker/runtime";
import type { HostApi, LogLevel } from "app/contracts/hosts";
import type { ConnectionConfig } from "connection/contracts/config";

/** Global facades the composition builds; the runtime adds `runtime` itself. */
type BuiltGlobalApi = Omit<GlobalApi, "runtime">;

/**
 * The worker's composition root (architecture decision 7): the one place
 * that knows which module goes into which layer. A module that moves in
 * adds its factory call here and its facade to `app/contracts/worker-api`.
 */
/** A layer's log, under one context; nobody waits for it. */
function logTo(scope: LayerScope, context: string) {
    return (
        level: LogLevel,
        message: string,
        details?: Record<string, unknown>,
    ): void => {
        void scope.host.log
            .write(level, message, context, details)
            .catch(() => {});
    };
}

function buildGlobal(scope: LayerScope): Part<BuiltGlobalApi> {
    return {
        api: {
            webKeys: createWebKeys(),
            webdav: createWebDavFacade(scope.fetch, logTo(scope, "WebDav")),
        },
        dispose() {},
    };
}

async function buildConnection(
    scope: LayerScope,
    _global: BuiltGlobalApi,
    config: ConnectionConfig,
): Promise<ConnectionPart<ConnectionApi, ConnectionConfig>> {
    const connection = await openConnection(config, logTo(scope, "Connection"));
    // For attachments (stage 6): files from WebDAV when it is set up.
    const webdavLog = logTo(scope, "WebDav");
    let webdav =
        config.webdav === null
            ? null
            : new WebDavClient(config.webdav, scope.fetch, webdavLog);
    return {
        api: { connection: connection.facade },
        update(next) {
            connection.update(next);
            if (next.webdav === null) webdav = null;
            else if (webdav === null) {
                webdav = new WebDavClient(next.webdav, scope.fetch, webdavLog);
            } else webdav.update(next.webdav);
        },
        dispose: () => connection.dispose(),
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
            runtime = await WorkerRuntime.start({
                host,
                fetch,
                buildGlobal,
                buildConnection,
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
