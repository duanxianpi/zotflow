import type { ConnectOutcome, Gen, GenWiredAll } from "app/protocol/connection";
import type { HostApi } from "app/protocol/hosts";
import type {
    ConnectionFacade,
    LocalZoteroFacade,
    WebKeysFacade,
} from "modules/connection/protocol/rpc";
import type { ConnectionConfig } from "modules/connection/core/config";
import type {
    LibrariesFacade,
    SyncModesFacade,
} from "modules/library/protocol/rpc";
import type { ConflictsFacade, SyncFacade } from "modules/sync/protocol/rpc";
import type { TasksFacade } from "modules/tasks/protocol/rpc";
import type { WebDavFacade } from "modules/webdav/protocol/rpc";

/**
 * The worker's API (architecture decisions 4 and 7): a
 * plain nested object of per-module facades, each declared in its module's
 * `protocol/rpc.ts` and listed here. Calls are Comlink path calls
 * (`api.sourceNote.open(…)`), never `Comlink.proxy` callbacks; only
 * structured-clone data crosses.
 *
 * A module joins one of two layers:
 * - global: built once when the app starts (template engine, convert, CSL,
 *   search rules, logging);
 * - connection: rebuilt on every switch of Zotero connection (store,
 *   backend, sync, attachments, source note, editor, annotation, …).
 */

/** The runtime's own facade, always present. */
export interface RuntimeApi {
    /** The connection generation the worker serves now. */
    gen(): Gen;
}

/** Facades of the global layer. */
export interface GlobalApi {
    runtime: RuntimeApi;
    webKeys: WebKeysFacade;
    localZotero: LocalZoteroFacade;
    webdav: WebDavFacade;
    syncModes: SyncModesFacade;
}

/**
 * Facades of the per-connection layer. Add `module: ModuleApi` here and the
 * module's name to `CONNECTION_FACADES` when a module moves in.
 */
export interface ConnectionApi {
    connection: ConnectionFacade;
    libraries: LibrariesFacade;
    sync: SyncFacade;
    conflicts: ConflictsFacade;
    tasks: TasksFacade;
}

/**
 * The connection facades by name. Both sides need the list at run time: the
 * worker to wire each facade to the current layer, the main thread to add
 * the generation to each call.
 */
export const CONNECTION_FACADES = [
    "connection",
    "libraries",
    "sync",
    "conflicts",
    "tasks",
] as const satisfies readonly (keyof ConnectionApi)[];

/** Fails to compile while a key of `ConnectionApi` is missing from the list. */
export const CONNECTION_FACADES_COMPLETE: [
    Exclude<keyof ConnectionApi, (typeof CONNECTION_FACADES)[number]>,
] extends [never]
    ? true
    : never = true;

/** The worker's API as it travels: connection facades take `gen` first. */
export type WorkerApi = GlobalApi & GenWiredAll<ConnectionApi>;

/** What `app.start` reports back. */
export interface StartInfo {
    gen: Gen;
}

/** What the worker exposes over Comlink (`app/worker/entry.ts`). */
export interface AppWorkerEntry {
    /** Build the global layer; no connection is open yet. */
    start(host: HostApi): Promise<StartInfo>;
    /**
     * Open the connection `config` describes, take new credentials for the
     * open one, or close it (`null`). Only the main thread's connection
     * feature calls this (architecture decision 9).
     */
    connect(config: ConnectionConfig | null): Promise<ConnectOutcome>;
    /** Dispose every layer; later calls fail with RUNTIME_NOT_READY. */
    stop(): Promise<void>;
    /** The facades. Read on every call, so a call always meets the current layer. */
    readonly api: WorkerApi;
}
