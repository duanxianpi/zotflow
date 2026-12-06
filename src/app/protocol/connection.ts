/**
 * Connection generations (architecture decision 4).
 *
 * The worker serves one Zotero connection at a time. Every switch bumps the
 * generation; a call made for an older generation is refused by the worker,
 * and a result or event for one is dropped by the main thread. Facades of
 * the per-connection layer therefore travel in their "wired" form, with the
 * caller's generation as the first argument. Module contracts declare their
 * facades without it; the wiring adds and removes it.
 */

/** Generation of the active Zotero connection; grows by one on every switch. */
export type Gen = number;

/** One facade's wire form: each method takes the caller's generation first. */
export type GenWired<F> = {
    [K in keyof F]: F[K] extends (...args: infer A) => infer R
        ? (gen: Gen, ...args: A) => Promise<Awaited<R>>
        : never;
};

/** Every facade of a layer in wire form. */
export type GenWiredAll<C> = { [M in keyof C]: GenWired<C[M]> };

/** One facade as callers on the other thread see it: every method async. */
export type AsyncFacade<F> = {
    [K in keyof F]: F[K] extends (...args: infer A) => infer R
        ? (...args: A) => Promise<Awaited<R>>
        : never;
};

/** Why a connection could not be opened; plain data, so it crosses threads. */
export interface ConnectError {
    code: string;
    message: string;
}

/**
 * What `connect` did. `gen` is the generation serving afterwards (the main
 * thread adopts it):
 * - `connected`: a layer for the new config serves;
 * - `updated`: the same connection serves, with the config's credentials;
 * - `disconnected`: no layer serves, as asked;
 * - `fellBack`: the new config failed; the previous one serves again;
 * - `failed`: the new config failed and nothing serves.
 */
export type ConnectOutcome =
    | { status: "connected" | "updated" | "disconnected"; gen: Gen }
    | { status: "fellBack" | "failed"; gen: Gen; error: ConnectError };
