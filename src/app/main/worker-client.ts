import { CONNECTION_FACADES } from "app/contracts/worker-api";
import { ZotFlowError, ZotFlowErrorCode } from "shared/error";

import type * as Comlink from "comlink";
import type { AsyncFacade, Gen } from "app/contracts/connection";
import type {
    ConnectionApi,
    GlobalApi,
    WorkerApi,
} from "app/contracts/worker-api";
import type { GenerationTracker } from "app/main/generation";

/** The worker's facades as main-thread code calls them. */
export type WorkerClient = {
    [M in keyof GlobalApi]: AsyncFacade<GlobalApi[M]>;
} & {
    [M in keyof ConnectionApi]: AsyncFacade<ConnectionApi[M]>;
};

/**
 * Wrap the worker's remote API (architecture decision 4). Global facades
 * pass through. Connection facades get the current generation as first
 * argument, and a result that arrives after the generation moved on is
 * dropped: the call rejects with STALE_CONNECTION instead.
 */
export function createWorkerClient(
    remote: Comlink.Remote<WorkerApi>,
    generation: GenerationTracker,
    connectionFacades: readonly string[] = CONNECTION_FACADES,
): WorkerClient {
    const connection = new Set<string>(connectionFacades);
    const wired = new Map<string, object>();
    return new Proxy({} as WorkerClient, {
        get(_target, name) {
            if (typeof name !== "string" || name === "then") return undefined;
            const facade = (remote as unknown as Record<string, unknown>)[
                name
            ];
            if (!connection.has(name)) return facade;
            let client = wired.get(name);
            if (client === undefined) {
                client = wireFacade(
                    name,
                    facade as Record<string, unknown>,
                    generation,
                );
                wired.set(name, client);
            }
            return client;
        },
    });
}

function wireFacade(
    name: string,
    remote: Record<string, unknown>,
    generation: GenerationTracker,
): object {
    return new Proxy(
        {},
        {
            get(_target, method) {
                if (typeof method !== "string" || method === "then") {
                    return undefined;
                }
                return async (...args: unknown[]) => {
                    const gen: Gen = generation.current;
                    const call = remote[method] as (
                        ...a: unknown[]
                    ) => Promise<unknown>;
                    let result: unknown;
                    try {
                        result = await call(gen, ...args);
                    } catch (error) {
                        // The worker names the generation it serves: catch up,
                        // so the next call is not refused too.
                        const serving = ZotFlowError.isZotFlowError(error)
                            ? error.data?.serving
                            : undefined;
                        if (typeof serving === "number") {
                            generation.adopt(serving);
                        }
                        throw error;
                    }
                    if (generation.current !== gen) {
                        throw new ZotFlowError(
                            ZotFlowErrorCode.STALE_CONNECTION,
                            "WorkerClient",
                            `${name}.${method} answered for connection ${gen}, now ${generation.current}`,
                        );
                    }
                    return result;
                };
            },
        },
    );
}
