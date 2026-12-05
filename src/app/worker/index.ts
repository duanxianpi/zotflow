import { CONNECTION_FACADES } from "app/contracts/worker-api";
import { WorkerRuntime } from "app/worker/runtime";
import { ZotFlowError, ZotFlowErrorCode } from "shared/error";
import { installErrorTransfer } from "shared/rpc";

import type {
    AppWorkerEntry,
    ConnectionApi,
    GlobalApi,
    WorkerApi,
} from "app/contracts/worker-api";
import type { Part } from "app/worker/runtime";
import type { HostApi } from "app/contracts/hosts";

/** Global facades the composition builds; the runtime adds `runtime` itself. */
type BuiltGlobalApi = Omit<GlobalApi, "runtime">;

/**
 * The worker's composition root (architecture decision 7): the one place
 * that knows which module goes into which layer. A module that moves in
 * adds its factory call here and its facade to `app/contracts/worker-api`.
 */
function buildGlobal(): Part<BuiltGlobalApi> {
    return { api: {}, dispose() {} };
}

function buildConnection(): Part<ConnectionApi> {
    return { api: {}, dispose() {} };
}

/**
 * The worker's entry, exposed over Comlink by `app/worker/entry.ts`.
 * Nothing is built until the main thread calls `start`.
 */
export function createAppWorker(): AppWorkerEntry {
    installErrorTransfer();
    let runtime:
        | WorkerRuntime<BuiltGlobalApi, ConnectionApi>
        | undefined;

    return {
        async start(host: HostApi) {
            if (runtime !== undefined) {
                throw new ZotFlowError(
                    ZotFlowErrorCode.RUNTIME_NOT_READY,
                    "AppWorker",
                    "The worker runtime has already started",
                );
            }
            runtime = await WorkerRuntime.start({
                host,
                buildGlobal,
                buildConnection,
                connectionFacades: CONNECTION_FACADES,
            });
            return { gen: runtime.gen };
        },
        async stop() {
            const stopping = runtime;
            runtime = undefined;
            await stopping?.stop();
        },
        get api(): WorkerApi {
            if (runtime === undefined) {
                throw new ZotFlowError(
                    ZotFlowErrorCode.RUNTIME_NOT_READY,
                    "AppWorker",
                    "The worker runtime has not started",
                );
            }
            return runtime.api;
        },
    };
}
