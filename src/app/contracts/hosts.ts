import type { EventEnvelope } from "app/contracts/events";

/**
 * What the main thread offers the worker (architecture decision 4): one
 * object per capability, so a module receives only the hosts it needs.
 * Vault, network and platform hosts join here with the modules that use
 * them.
 *
 * Every method returns a promise: on the worker these are Comlink calls.
 * A worker that does not need the answer writes `void host.log.write(…)`.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

/** Writes to the main thread's log (Activity Center, console). */
export interface LogHost {
    write(
        level: LogLevel,
        message: string,
        context: string,
        details?: unknown,
    ): Promise<void>;
}

/** Delivers worker events to the main thread's event router. */
export interface EventHost {
    dispatch(envelope: EventEnvelope): Promise<void>;
}

/** All host capabilities, as handed to the worker when the app starts. */
export interface HostApi {
    log: LogHost;
    events: EventHost;
}
