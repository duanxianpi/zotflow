import { ZotFlowError, ZotFlowErrorCode } from "shared/error";

import type { Gen, GenWiredAll } from "app/contracts/connection";
import type { AppEventName, AppEvents } from "app/contracts/events";
import type { HostApi } from "app/contracts/hosts";
import type { RuntimeApi } from "app/contracts/worker-api";

const CONTEXT = "WorkerRuntime";

/** What every factory in the worker returns: its facade and how to release it. */
export interface Part<Api> {
    api: Api;
    dispose(): void | Promise<void>;
}

/** What a layer's factories receive. */
export interface LayerScope {
    host: HostApi;
    /** The generation this layer serves; `null` for the global layer. */
    gen: Gen | null;
    /** Raise an event for the main thread, stamped with this layer's generation. */
    emit<N extends AppEventName>(name: N, payload: AppEvents[N]): void;
    /** Report an error that has no caller to return to. */
    reportError(message: string, error: unknown): void;
}

export interface RuntimeOptions<G extends object, C extends object> {
    host: HostApi;
    buildGlobal(scope: LayerScope): Part<G> | Promise<Part<G>>;
    buildConnection(
        scope: LayerScope & { gen: Gen },
        global: G,
    ): Part<C> | Promise<Part<C>>;
    /** The connection facades by name (`CONNECTION_FACADES`). */
    connectionFacades: readonly (keyof C & string)[];
}

/** The API a runtime serves: global facades as built, connection facades wired. */
export type RuntimeFacades<G, C> = G & { runtime: RuntimeApi } & GenWiredAll<C>;

/**
 * The worker's two layers (architecture decision 7).
 *
 * The global layer is built once. The connection layer is rebuilt on every
 * switch, and each switch bumps the generation. Connection facades are
 * stable objects that, on every call, check the caller's generation and
 * then delegate to the layer that serves it now; a call for an older
 * generation fails with STALE_CONNECTION.
 */
export class WorkerRuntime<G extends object, C extends object> {
    readonly api: RuntimeFacades<G, C>;

    private _gen: Gen = 0;
    private connection: Part<C> | undefined;
    private stopped = false;
    /** Switches run one after another. */
    private switching: Promise<unknown> = Promise.resolve();

    private constructor(
        private readonly options: RuntimeOptions<G, C>,
        private readonly global: Part<G>,
    ) {
        const facades: Record<string, unknown> = {
            ...global.api,
            runtime: { gen: () => this._gen } satisfies RuntimeApi,
        };
        for (const name of options.connectionFacades) {
            facades[name] = this.wireFacade(name);
        }
        this.api = facades as RuntimeFacades<G, C>;
    }

    /** Build the global layer, then the first connection layer. */
    static async start<G extends object, C extends object>(
        options: RuntimeOptions<G, C>,
    ): Promise<WorkerRuntime<G, C>> {
        const global = await options.buildGlobal(makeScope(options.host, null));
        const runtime = new WorkerRuntime(options, global);
        try {
            await runtime.switchConnection();
        } catch (error) {
            await runtime.stop();
            throw error;
        }
        return runtime;
    }

    get gen(): Gen {
        return this._gen;
    }

    /**
     * Replace the connection layer. The generation moves first, so calls
     * for the old layer are refused while the new one is built. If building
     * fails, no layer serves until the next switch, and the error is thrown.
     */
    switchConnection(): Promise<Gen> {
        const next = this.switching.then(() => this.doSwitch());
        this.switching = next.catch(() => undefined);
        return next;
    }

    /** Dispose the connection layer, then the global one. */
    async stop(): Promise<void> {
        if (this.stopped) return;
        this.stopped = true;
        await this.switching;
        this._gen += 1;
        const connection = this.connection;
        this.connection = undefined;
        if (connection !== undefined) {
            await this.disposePart(connection, "connection");
        }
        await this.disposePart(this.global, "global");
    }

    private async doSwitch(): Promise<Gen> {
        if (this.stopped) {
            throw new ZotFlowError(
                ZotFlowErrorCode.RUNTIME_NOT_READY,
                CONTEXT,
                "The worker runtime has stopped",
            );
        }
        const gen = ++this._gen;
        const previous = this.connection;
        this.connection = undefined;
        if (previous !== undefined) {
            await this.disposePart(previous, "connection");
        }
        const scope = makeScope(this.options.host, gen);
        this.connection = await this.options.buildConnection(
            scope,
            this.global.api,
        );
        scope.emit("app.connectionChanged", { gen });
        return gen;
    }

    /** The layer serving `gen`, or the reason there is none. */
    private layerFor(gen: Gen): C {
        if (gen !== this._gen) {
            throw new ZotFlowError(
                ZotFlowErrorCode.STALE_CONNECTION,
                CONTEXT,
                `Call for connection ${gen}; the worker serves ${this._gen}`,
                { serving: this._gen },
            );
        }
        if (this.connection === undefined) {
            throw new ZotFlowError(
                ZotFlowErrorCode.RUNTIME_NOT_READY,
                CONTEXT,
                "No connection layer is serving",
            );
        }
        return this.connection.api;
    }

    /**
     * A stable facade whose methods take the caller's generation first and
     * call the same method on the current layer's facade. A Proxy, because
     * the method names live only in the module's types.
     */
    private wireFacade(name: keyof C & string): object {
        return new Proxy(
            {},
            {
                get: (_target, method) => {
                    // Not a method name: symbols, and `then`, which would
                    // make the facade look like a promise to an `await`.
                    if (typeof method !== "string" || method === "then") {
                        return undefined;
                    }
                    return async (gen: Gen, ...args: unknown[]) => {
                        const facade = this.layerFor(gen)[name] as Record<
                            string,
                            unknown
                        >;
                        const fn = facade[method];
                        if (typeof fn !== "function") {
                            throw new ZotFlowError(
                                ZotFlowErrorCode.UNKNOWN,
                                CONTEXT,
                                `${name}.${method} is not a method`,
                            );
                        }
                        return await (fn as (...a: unknown[]) => unknown).apply(
                            facade,
                            args,
                        );
                    };
                },
            },
        );
    }

    private async disposePart(
        part: Part<unknown>,
        layer: string,
    ): Promise<void> {
        try {
            await part.dispose();
        } catch (error) {
            void this.options.host.log
                .write(
                    "error",
                    `Disposing the ${layer} layer failed`,
                    CONTEXT,
                    error,
                )
                .catch(ignore);
        }
    }
}

function makeScope<G extends Gen | null>(
    host: HostApi,
    gen: G,
): LayerScope & { gen: G } {
    return {
        host,
        gen,
        emit(name, payload) {
            void host.events.dispatch({ name, payload, gen }).catch(ignore);
        },
        reportError(message, error) {
            void host.log.write("error", message, CONTEXT, error).catch(ignore);
        },
    };
}

/** A host call nobody waits for may fail (the main thread is going away). */
function ignore(): void {}
