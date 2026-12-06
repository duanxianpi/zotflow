import { errorMessage, ZotFlowError, ZotFlowErrorCode } from "shared/error";

import type {
    ConnectError,
    ConnectOutcome,
    Gen,
    GenWiredAll,
} from "app/contracts/connection";
import type { AppEventName, AppEvents } from "app/contracts/events";
import type { HostApi } from "app/contracts/hosts";
import type { RuntimeApi } from "app/contracts/worker-api";

const CONTEXT = "WorkerRuntime";

/** What every factory in the worker returns: its facade and how to release it. */
export interface Part<Api> {
    api: Api;
    dispose(): void | Promise<void>;
}

/** A connection layer: it may take new credentials without a rebuild. */
export interface ConnectionPart<Api, Cfg> extends Part<Api> {
    /** Take a config with the same identity; throwing rebuilds the layer. */
    update?(config: Cfg): void | Promise<void>;
}

/** What a layer's factories receive. */
export interface LayerScope {
    host: HostApi;
    /** HTTP through the main thread (`NetHost`); use this, not the global. */
    fetch: HostFetch;
    /** The generation this layer serves; `null` for the global layer. */
    gen: Gen | null;
    /** Raise an event for the main thread, stamped with this layer's generation. */
    emit<N extends AppEventName>(name: N, payload: AppEvents[N]): void;
    /** Report an error that has no caller to return to. */
    reportError(message: string, error: unknown): void;
}

/** `fetch` as the worker's code calls it. */
export type HostFetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface RuntimeOptions<G extends object, C extends object, Cfg> {
    host: HostApi;
    fetch: HostFetch;
    buildGlobal(scope: LayerScope): Part<G> | Promise<Part<G>>;
    buildConnection(
        scope: LayerScope & { gen: Gen },
        global: G,
        config: Cfg,
    ): ConnectionPart<C, Cfg> | Promise<ConnectionPart<C, Cfg>>;
    /** Configs with the same identity open the same connection. */
    identify(config: Cfg): string;
    /** The connection facades by name (`CONNECTION_FACADES`). */
    connectionFacades: readonly (keyof C & string)[];
}

interface Serving<C, Cfg> {
    part: ConnectionPart<C, Cfg>;
    config: Cfg;
    identity: string;
}

/** The API a runtime serves: global facades as built, connection facades wired. */
export type RuntimeFacades<G, C> = G & { runtime: RuntimeApi } & GenWiredAll<C>;

/**
 * The worker's two layers (architecture decision 7).
 *
 * The global layer is built when the runtime starts. A connection layer is
 * built by `connect`, for one config at a time; none serves until then.
 * Every new layer, and every disconnect, bumps the generation. Connection
 * facades are stable objects that, on every call, check the caller's
 * generation and then delegate to the layer that serves it now; a call for
 * an older generation fails with STALE_CONNECTION.
 */
export class WorkerRuntime<G extends object, C extends object, Cfg> {
    readonly api: RuntimeFacades<G, C>;

    private _gen: Gen = 0;
    private serving: Serving<C, Cfg> | undefined;
    private stopped = false;
    /** Connects run one after another. */
    private queue: Promise<unknown> = Promise.resolve();

    private constructor(
        private readonly options: RuntimeOptions<G, C, Cfg>,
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

    /** Build the global layer. No connection serves until `connect`. */
    static async start<G extends object, C extends object, Cfg>(
        options: RuntimeOptions<G, C, Cfg>,
    ): Promise<WorkerRuntime<G, C, Cfg>> {
        const global = await options.buildGlobal(
            makeScope(options.host, options.fetch, null),
        );
        return new WorkerRuntime(options, global);
    }

    get gen(): Gen {
        return this._gen;
    }

    /**
     * Serve `config`, or no connection for `null`.
     *
     * A config with the identity of the serving one goes to that layer's
     * `update`: same generation, nothing rebuilt. A layer without `update`,
     * or whose `update` throws, is rebuilt. Any other config replaces
     * the layer: the generation moves first, so calls for the old layer are
     * refused while the new one is built. If building fails, the previous
     * config is built again (the generation moves again); if that fails too,
     * or there was none, nothing serves. Failures are logged here and
     * reported in the outcome, never thrown.
     */
    connect(config: Cfg | null): Promise<ConnectOutcome> {
        const next = this.queue.then(() => this.doConnect(config));
        this.queue = next.catch(() => undefined);
        return next;
    }

    /** Dispose the connection layer, then the global one. */
    async stop(): Promise<void> {
        if (this.stopped) return;
        this.stopped = true;
        await this.queue;
        this._gen += 1;
        await this.drop();
        await this.disposePart(this.global, "global");
    }

    private async doConnect(config: Cfg | null): Promise<ConnectOutcome> {
        if (this.stopped) {
            throw new ZotFlowError(
                ZotFlowErrorCode.RUNTIME_NOT_READY,
                CONTEXT,
                "The worker runtime has stopped",
            );
        }
        if (config === null) {
            if (this.serving !== undefined) {
                this._gen += 1;
                await this.drop();
                this.announce();
            }
            return { status: "disconnected", gen: this._gen };
        }

        const identity = this.options.identify(config);
        const serving = this.serving;
        if (
            serving?.identity === identity &&
            serving.part.update !== undefined
        ) {
            try {
                await serving.part.update(config);
                serving.config = config;
                return { status: "updated", gen: this._gen };
            } catch (error) {
                this.log("Updating the connection failed; rebuilding", error);
            }
        }

        const previous = serving?.config;
        try {
            await this.build(config, identity);
            return { status: "connected", gen: this._gen };
        } catch (error) {
            this.log("Opening the connection failed", error);
            const failure = toConnectError(error);
            if (previous !== undefined) {
                try {
                    await this.build(previous, this.options.identify(previous));
                    return {
                        status: "fellBack",
                        gen: this._gen,
                        error: failure,
                    };
                } catch (again) {
                    this.log("Reopening the previous connection failed", again);
                }
            }
            this.announce();
            return { status: "failed", gen: this._gen, error: failure };
        }
    }

    /** Replace the serving layer with one for `config`; throws if it fails. */
    private async build(config: Cfg, identity: string): Promise<void> {
        const gen = ++this._gen;
        await this.drop();
        const scope = makeScope(this.options.host, this.options.fetch, gen);
        const part = await this.options.buildConnection(
            scope,
            this.global.api,
            config,
        );
        this.serving = { part, config, identity };
        this.announce();
    }

    /** Dispose the serving layer, if any. */
    private async drop(): Promise<void> {
        const serving = this.serving;
        this.serving = undefined;
        if (serving !== undefined) {
            await this.disposePart(serving.part, "connection");
        }
    }

    private announce(): void {
        makeScope(this.options.host, this.options.fetch, this._gen).emit(
            "app.connectionChanged",
            { gen: this._gen },
        );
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
        if (this.serving === undefined) {
            throw new ZotFlowError(
                this.stopped
                    ? ZotFlowErrorCode.RUNTIME_NOT_READY
                    : ZotFlowErrorCode.NOT_CONNECTED,
                CONTEXT,
                "No Zotero connection is open",
            );
        }
        return this.serving.part.api;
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
            this.log(`Disposing the ${layer} layer failed`, error);
        }
    }

    private log(message: string, error: unknown): void {
        void this.options.host.log
            .write("error", message, CONTEXT, error)
            .catch(ignore);
    }
}

function makeScope<G extends Gen | null>(
    host: HostApi,
    fetch: HostFetch,
    gen: G,
): LayerScope & { gen: G } {
    return {
        host,
        fetch,
        gen,
        emit(name, payload) {
            void host.events.dispatch({ name, payload, gen }).catch(ignore);
        },
        reportError(message, error) {
            void host.log.write("error", message, CONTEXT, error).catch(ignore);
        },
    };
}

function toConnectError(error: unknown): ConnectError {
    return {
        code: ZotFlowError.isZotFlowError(error)
            ? error.code
            : ZotFlowErrorCode.UNKNOWN,
        message: errorMessage(error),
    };
}

/** A host call nobody waits for may fail (the main thread is going away). */
function ignore(): void {}
