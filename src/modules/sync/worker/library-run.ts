import Dexie from "dexie";

import { transact } from "modules/store/worker";
import { ZotFlowError, ZotFlowErrorCode } from "common/error";

import type { Backend, LibraryRef } from "modules/backend/worker";
import type {
    AnyIDBZoteroItem,
    IDBZoteroLibrary,
} from "modules/store/core/schema";
import type { LibraryTx, ZotFlowDB } from "modules/store/worker";
import type { ItemIdentifier } from "modules/sync/core/sync";
import type { LibraryModes } from "modules/sync/worker/library";

/** Keys per `itemKey=` request; the server silently truncates beyond 100. */
export const FETCH_BULK_SIZE = 100;
/** Waits before retrying after the library changed under us, in seconds (Zotero's `conflictDelayIntervals`). */
export const CONFLICT_DELAYS_S = [10, 20, 40, 60, 120, 240, 300];

export type SyncLog = (
    level: "debug" | "info" | "warn" | "error",
    message: string,
    details?: Record<string, unknown>,
) => void;

/** What every library's sync works with; the same for a whole connection. */
export interface LibraryRunDeps {
    store: ZotFlowDB;
    backend: Backend;
    libraries: LibraryModes;
    log: SyncLog;
    /**
     * Rows a download removed, after the transaction that removed them:
     * the files that go with them (annotation images) are someone else's.
     */
    onItemsRemoved: (
        libraryID: number,
        rows: AnyIDBZoteroItem[],
    ) => Promise<void>;
    /** Waits `ms`, rejecting if `signal` aborts. */
    sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
    /** The clock (epoch ms), for the retry queue. */
    now: () => number;
}

export interface LibraryRunOptions {
    signal?: AbortSignal;
    /** Where to note the items a download added, changed or removed under. */
    changedItems?: ItemIdentifier[];
    /** Progress of a download: objects fetched of those listed. */
    onDownload?: (done: number, total: number) => void;
}

/**
 * One sync of one library: what its phases (collections, download, upload)
 * work with, and what they collect and report while it runs.
 */
export class LibraryRun {
    readonly store: ZotFlowDB;
    readonly backend: Backend;
    readonly libraries: LibraryModes;
    readonly log: SyncLog;
    readonly onItemsRemoved: LibraryRunDeps["onItemsRemoved"];
    readonly sleep: LibraryRunDeps["sleep"];
    readonly now: LibraryRunDeps["now"];

    readonly libraryID: number;
    readonly signal?: AbortSignal;
    /** Items a download added, changed or removed under. */
    readonly changedItems: ItemIdentifier[];
    readonly onDownload?: (done: number, total: number) => void;
    /** Something views show was stored. */
    touched = false;
    /** Items sent again without the collections the server lacks. */
    readonly collectionsDropped = new Set<string>();
    /** Why the server takes no write, once it said so. */
    refusal?: string;

    constructor(
        deps: LibraryRunDeps,
        readonly library: LibraryRef,
        options: LibraryRunOptions = {},
    ) {
        this.store = deps.store;
        this.backend = deps.backend;
        this.libraries = deps.libraries;
        this.log = deps.log;
        this.onItemsRemoved = deps.onItemsRemoved;
        this.sleep = deps.sleep;
        this.now = deps.now;
        this.libraryID = library.id;
        this.signal = options.signal;
        this.changedItems = options.changedItems ?? [];
        this.onDownload = options.onDownload;
    }

    /** `transact` on the library, noting whether it has changes to announce. */
    async write<T>(change: (tx: LibraryTx) => Promise<T>): Promise<T> {
        let changed = false;
        const result = await transact(
            this.store,
            this.libraryID,
            async (tx) => {
                const value = await change(tx);
                changed = tx.changed;
                return value;
            },
        );
        if (changed) this.touched = true;
        return result;
    }

    nowISO(): string {
        return new Date(this.now()).toISOString();
    }

    /** Every key of the library, for `where("[libraryID+key]").between(…)`. */
    get range(): [[number, unknown], [number, unknown]] {
        return [
            [this.libraryID, Dexie.minKey],
            [this.libraryID, Dexie.maxKey],
        ];
    }
}

export function chunk<T>(array: T[], size: number): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < array.length; i += size)
        out.push(array.slice(i, i + size));
    return out;
}

/**
 * `error` with what the engine was doing in front of its message. A
 * backend's ZotFlowError keeps its code and data (the HTTP status); the
 * engine's own passes through as it is; any other error becomes `code`.
 */
export function inContext(
    error: unknown,
    code: ZotFlowErrorCode,
    message: string,
): ZotFlowError {
    if (error instanceof ZotFlowError && error.context !== "SyncEngine") {
        return new ZotFlowError(
            error.code,
            "SyncEngine",
            `${message}: ${error.message}`,
            {
                ...error.data,
                cause: error,
            },
        );
    }
    return ZotFlowError.wrap(error, code, "SyncEngine", message);
}

/**
 * A library's version only grows, and the cursors were read from the
 * server: one behind them means its data went back (a restored backup).
 * Versions then no longer tell old from new, so nothing is synced
 * (decision of 2026-12-07; handling it is for a later UI).
 */
export function assertNotBehind(
    library: IDBZoteroLibrary | undefined,
    version: number,
): void {
    const known = Math.max(
        library?.itemVersion ?? 0,
        library?.collectionVersion ?? 0,
    );
    if (version >= known) return;
    throw new ZotFlowError(
        ZotFlowErrorCode.SERVER_BEHIND,
        "SyncEngine",
        `Zotero's data is older than what ZotFlow last synced (version ${version}, was ${known}). Zotero may have been restored from a backup. This library is not synced.`,
    );
}
