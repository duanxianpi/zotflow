import type { EventEnvelope } from "app/contracts/events";

/**
 * What the main thread offers the worker (architecture decision 4): one
 * object per capability, so a module receives only the hosts it needs.
 * Vault and platform hosts join here with the modules that use them.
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

/** One HTTP request, as the worker hands it to the main thread. */
export interface NetRequest {
    url: string;
    method: string;
    /** Every value a string: Obsidian on iOS drops other values silently. */
    headers: Record<string, string>;
    body?: string | ArrayBuffer;
}

/** The answer to a `NetRequest`, whatever its status. */
export interface NetResponse {
    status: number;
    headers: Record<string, string>;
    /** Empty when the response had no body. */
    body: ArrayBuffer;
}

/**
 * The network, through Obsidian's `requestUrl` on the main thread: no CORS,
 * and it works on mobile. Every status resolves; the promise rejects only
 * when no answer came (offline, DNS, TLS).
 */
export interface NetHost {
    request(request: NetRequest): Promise<NetResponse>;
}

/** All host capabilities, as handed to the worker when the app starts. */
export interface HostApi {
    log: LogHost;
    events: EventHost;
    net: NetHost;
}
