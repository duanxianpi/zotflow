import Dexie from "dexie";

import { backendStatus } from "modules/backend/worker";
import {
    afterWrite,
    beforeSend,
    fromServer,
    hasPendingChanges,
    isLocalRecreation,
    joinGroup,
    markForRecreation,
    onRemoteObject,
    settleJournal,
} from "modules/store/shared/decide";
import { normalizeCollection } from "modules/store/shared/normalize";
import {
    deleteQueueEntry,
    getDescendants,
    putGroup,
    putQueueEntry,
    readKey,
    setNeedsFullSync,
    syncTransaction,
    SyncWriter,
} from "modules/store/worker";
import { errorMessage, ZotFlowError, ZotFlowErrorCode } from "common/error";
import { abortableSleep } from "common/timers";

import type { Backend, LibraryRef } from "modules/backend/worker";
import type {
    AnyIDBZoteroItem,
    IDBZoteroCollection,
    ItemDataJSON,
} from "modules/store/shared/schema";
import type {
    FollowUp,
    WriteObject,
    WriteResult,
} from "modules/store/shared/decide";
import type { KeyState } from "modules/store/shared/model";
import type { ZotFlowDB } from "modules/store/worker";
import type { AnyZoteroItem } from "common/zotero/api";
import type {
    ItemIdentifier,
    LibrarySyncMode,
    SyncResult,
} from "modules/sync/shared/sync";
import type { LibraryModes } from "modules/sync/worker/library";

/* ================================================================ */
/*  Constants (docs/sync-architecture.md §7.5)                       */
/* ================================================================ */

/** Keys per `itemKey=` request; the server silently truncates beyond 100. */
const FETCH_BULK_SIZE = 100;
/** Objects per write request (API limit). */
const WRITE_BULK_SIZE = 50;
/** Keys per batch DELETE. */
const DELETE_BULK_SIZE = 50;
/** Upload/download rounds per library per sync (Zotero's `maxUploadTries`). */
const MAX_SYNC_ATTEMPTS = 5;
/** Waits before retrying after the library changed under us, in seconds (Zotero's `conflictDelayIntervals`). */
const CONFLICT_DELAYS_S = [10, 20, 40, 60, 120, 240, 300];
/** Restarts of a download whose library changed mid-way before the library's sync fails. */
const MAX_DOWNLOAD_RESTARTS = 3;
/** Retry intervals for queued objects, in hours (Zotero's `_syncQueueIntervals`). */
const QUEUE_INTERVALS_H = [0.5, 1, 4, 16, 16, 16, 16, 16, 16, 16, 64];

/** How an upload pass ended (§4.1). */
type UploadOutcome =
    "success" | "nothing" | "library-conflict" | "object-conflict" | "restart";

/** The library changed while a download was reading it: start the download again. */
class DownloadRestart extends Error {}

export type SyncLog = (
    level: "debug" | "info" | "warn" | "error",
    message: string,
    details?: Record<string, unknown>,
) => void;

/** What the engine works with; one engine serves one connection. */
export interface SyncEngineDeps {
    store: ZotFlowDB;
    backend: Backend;
    libraries: LibraryModes;
    log: SyncLog;
    /**
     * Rows a download removed, after the transaction that removed them:
     * the files that go with them (annotation images) are someone else's.
     */
    onItemsRemoved?: (
        libraryID: number,
        rows: AnyIDBZoteroItem[],
    ) => Promise<void>;
}

/** Options a test may override. */
export interface SyncEngineOptions {
    /** Waits `ms`, rejecting if `signal` aborts. Tests pass a no-op. */
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    /** The clock (epoch ms), for the retry queue. */
    now?: () => number;
}

function chunk<T>(array: T[], size: number): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < array.length; i += size)
        out.push(array.slice(i, i + size));
    return out;
}

/** Parents before children, so a child never waits for a parent in the same batch. */
function sortParentsFirst(objects: AnyZoteroItem[]): AnyZoteroItem[] {
    const byKey = new Map(objects.map((o) => [o.key, o]));
    const depthOf = new Map<string, number>();
    const depth = (o: AnyZoteroItem, seen = new Set<string>()): number => {
        const known = depthOf.get(o.key);
        if (known !== undefined) return known;
        const parent = o.data.parentItem;
        let d = 0;
        if (parent && !seen.has(o.key)) {
            seen.add(o.key);
            const p = byKey.get(parent);
            d = p ? 1 + depth(p, seen) : 1;
        }
        depthOf.set(o.key, d);
        return d;
    };
    return [...objects].sort((a, b) => depth(a) - depth(b));
}

/**
 * `error` with what the engine was doing in front of its message. A
 * backend's ZotFlowError keeps its code and data (the HTTP status); the
 * engine's own passes through as it is; any other error becomes `code`.
 */
function inContext(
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

function libraryRange(
    libraryID: number,
): [[number, unknown], [number, unknown]] {
    return [
        [libraryID, Dexie.minKey],
        [libraryID, Dexie.maxKey],
    ];
}

function ref(libraryType: "user" | "group", libraryID: number): LibraryRef {
    return { type: libraryType, id: libraryID };
}

/**
 * Bidirectional sync engine, after Zotero's (docs/sync-architecture.md §4):
 * per library, upload first and download after; a download is consistent
 * (one library version throughout) and moves the cursor only when complete;
 * every decision is a pure function in `modules/store/shared/decide.ts`, applied in a
 * Dexie transaction that re-reads the object's state first. It reads and
 * writes Zotero only through its backend.
 */
export class SyncEngine {
    private readonly store: ZotFlowDB;
    private readonly backend: Backend;
    private readonly libraries: LibraryModes;
    private readonly log: SyncLog;
    private readonly onItemsRemoved: NonNullable<
        SyncEngineDeps["onItemsRemoved"]
    >;
    private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
    private readonly now: () => number;
    /**
     * The sync running on each library. Two sync tasks may overlap (one for
     * all libraries, one for a single library); a library is synced by one
     * at a time, or one could settle the other's in-flight writes as lost.
     */
    private libraryLocks = new Map<number, Promise<void>>();
    /** Progress of the running download (objects fetched of those listed), while `startSync` runs. */
    private reportDownload?: (done: number, total: number) => void;

    constructor(deps: SyncEngineDeps, options: SyncEngineOptions = {}) {
        this.store = deps.store;
        this.backend = deps.backend;
        this.libraries = deps.libraries;
        this.log = deps.log;
        this.onItemsRemoved = deps.onItemsRemoved ?? (() => Promise.resolve());
        this.sleep = options.sleep ?? abortableSleep;
        this.now = options.now ?? (() => Date.now());
    }

    /**
     * Syncs every library the account may use and the settings do not
     * ignore, or only `libraryId`. A library that fails is reported in the
     * result and the others go on; only an abort or a failure outside the
     * libraries rejects.
     */
    async startSync(
        signal?: AbortSignal,
        onProgress?: (
            completed: number,
            total: number,
            message: string,
        ) => void,
        libraryId?: number,
    ): Promise<SyncResult> {
        const nothing: SyncResult = {
            successCount: 0,
            failCount: 0,
            failures: [],
            changedItems: [],
            syncedLibraryIDs: [],
            uploadsBlocked: [],
        };
        if (signal?.aborted) return nothing;

        // Desktop Zotero is on this device: no network needed.
        if (this.backend.kind === "web" && !navigator.onLine) {
            throw new ZotFlowError(
                ZotFlowErrorCode.NETWORK_ERROR,
                "SyncEngine",
                "Device is offline",
            );
        }

        const libraries = await this.libraries.syncOrder();
        const syncs = async (id: number) => {
            const mode = this.libraries.mode(id);
            return (
                mode !== undefined &&
                mode !== "ignored" &&
                (await this.store.libraries.get(id)) !== undefined
            );
        };
        const activeLibraries: number[] = [];
        if (libraryId !== undefined) {
            if (await syncs(libraryId)) {
                activeLibraries.push(libraryId);
            } else {
                this.log(
                    "warn",
                    `Library ${libraryId} is ignored or not found.`,
                );
                return nothing;
            }
        } else {
            for (const id of libraries) {
                if (await syncs(id)) activeLibraries.push(id);
            }
        }

        let successCount = 0;
        const failures: SyncResult["failures"] = [];
        const uploadsBlocked: number[] = [];
        const changedItems: ItemIdentifier[] = [];

        this.log("debug", "Starting sync");

        try {
            const totalLibs = activeLibraries.length;
            for (let i = 0; i < activeLibraries.length; i++) {
                const libKey = activeLibraries[i]!;
                if (signal?.aborted) throw new Error("Aborted");
                const mode = this.libraries.mode(libKey);
                const lib = await this.store.libraries.get(libKey);
                if (!lib || mode === undefined || mode === "ignored") continue;

                onProgress?.(i, totalLibs, `Syncing library: ${lib.name}`);
                this.reportDownload = (done, total) =>
                    onProgress?.(
                        i,
                        totalLibs,
                        `Syncing library: ${lib.name} (${done}/${total} items)`,
                    );

                try {
                    const outcome = await this.withLibraryLock(
                        libKey,
                        signal,
                        () =>
                            this.syncLibrary(
                                lib.type,
                                libKey,
                                mode,
                                changedItems,
                                signal,
                            ),
                    );
                    if (outcome === "uploads-blocked") {
                        uploadsBlocked.push(libKey);
                    }
                    await this.store.libraries.update(libKey, {
                        syncedAt: new Date().toISOString().split(".")[0] + "Z",
                    });
                    successCount++;
                } catch (error: unknown) {
                    if (signal?.aborted) throw error;
                    const message = errorMessage(error);
                    failures.push({
                        libraryID: libKey,
                        name: lib.name,
                        message,
                    });
                    this.log(
                        "error",
                        `Library ${libKey} sync failed: ${message}`,
                        { error },
                    );
                }
            }

            onProgress?.(totalLibs, totalLibs, "Sync completed");
            return {
                successCount,
                failCount: failures.length,
                failures,
                changedItems,
                syncedLibraryIDs: activeLibraries,
                uploadsBlocked,
            };
        } catch (error) {
            this.log("error", errorMessage(error), { error });
            throw error;
        } finally {
            this.reportDownload = undefined;
            this.log("info", "Sync finished.");
        }
    }

    /** Runs `fn` once no other sync holds `libraryID`. */
    private async withLibraryLock<T>(
        libraryID: number,
        signal: AbortSignal | undefined,
        fn: () => Promise<T>,
    ): Promise<T> {
        const prev = this.libraryLocks.get(libraryID);
        let release!: () => void;
        const mine = new Promise<void>((resolve) => (release = resolve));
        const tail = (prev ?? Promise.resolve()).then(() => mine);
        this.libraryLocks.set(libraryID, tail);
        try {
            if (prev) {
                this.log(
                    "info",
                    `Library ${libraryID} is already syncing; waiting for it to finish`,
                );
                await prev;
            }
            if (signal?.aborted) throw new Error("Aborted");
            return await fn();
        } finally {
            release();
            if (this.libraryLocks.get(libraryID) === tail)
                this.libraryLocks.delete(libraryID);
        }
    }

    /* ================================================================ */
    /*  One library (§4.1)                                              */
    /* ================================================================ */

    /**
     * Syncs one library: collections, then (bidirectional) upload and
     * download rounds until nothing is left to upload, or (read-only) a
     * download. A bidirectional library whose backend cannot write (Zotero
     * has not allowed uploads) is downloaded only; its changes wait, and
     * the outcome says so when there are any.
     */
    async syncLibrary(
        libraryType: "user" | "group",
        libraryID: number,
        mode: LibrarySyncMode,
        changedItems: ItemIdentifier[] = [],
        signal?: AbortSignal,
    ): Promise<"done" | "uploads-blocked"> {
        await this.pullCollections(libraryType, libraryID, signal);
        await this.fetchMissingServerCopies(libraryType, libraryID, signal);

        const lib = await this.store.libraries.get(libraryID);
        const hasLocalData =
            (await this.store.items
                .where("[libraryID+key]")
                .between(...libraryRange(libraryID))
                .count()) > 0;
        if (lib?.needsFullSync || (!lib?.itemVersion && hasLocalData)) {
            await this.fullSync(libraryType, libraryID, changedItems, signal);
        }

        if (mode !== "bidirectional") {
            await this.download(libraryType, libraryID, changedItems, signal);
            return "done";
        }

        const downloadOnly = async () => {
            await this.download(libraryType, libraryID, changedItems, signal);
            return (await this.hasUploads(libraryID))
                ? "uploads-blocked"
                : "done";
        };
        if (!this.backend.capabilities.write) return downloadOnly();

        for (let attempt = 0; attempt < MAX_SYNC_ATTEMPTS; attempt++) {
            if (signal?.aborted) throw new Error("Aborted");
            let outcome: UploadOutcome;
            try {
                outcome = await this.upload(libraryType, libraryID, signal);
            } catch (error) {
                // Zotero refused the write key mid-sync: the backend stops
                // writing, and the download goes on.
                if (this.backend.capabilities.write) throw error;
                return downloadOnly();
            }
            switch (outcome) {
                case "success":
                case "nothing": {
                    const more = await this.download(
                        libraryType,
                        libraryID,
                        changedItems,
                        signal,
                    );
                    if (!more) return "done";
                    break;
                }
                case "library-conflict":
                    this.log(
                        "info",
                        `Library ${libraryID} changed during upload (412, attempt ${attempt + 1}/${MAX_SYNC_ATTEMPTS}); downloading before retrying`,
                    );
                    if (attempt > 0)
                        await this.sleep(
                            CONFLICT_DELAYS_S[attempt - 1]! * 1000,
                            signal,
                        );
                    await this.download(
                        libraryType,
                        libraryID,
                        changedItems,
                        signal,
                    );
                    break;
                case "object-conflict":
                    await this.fullSync(
                        libraryType,
                        libraryID,
                        changedItems,
                        signal,
                    );
                    break;
                case "restart":
                    break;
            }
        }
        this.log(
            "warn",
            `Library ${libraryID}: changes still waiting after ${MAX_SYNC_ATTEMPTS} rounds; they will sync next time.`,
        );
        return "done";
    }

    private nowISO(): string {
        return new Date(this.now()).toISOString();
    }

    /* ================================================================ */
    /*  Collections (pull-only)                                         */
    /* ================================================================ */

    private async pullCollections(
        libraryType: "user" | "group",
        libraryID: number,
        signal?: AbortSignal,
    ) {
        try {
            const library = ref(libraryType, libraryID);
            const libState = await this.store.libraries.get(libraryID);
            const localVersion = libState?.collectionVersion || 0;

            this.log("debug", `Pulling collections from v${localVersion}...`);

            const listing = await this.backend.collectionVersions(
                library,
                localVersion,
                signal,
            );
            const serverHeaderVersion = listing.version;

            if (serverHeaderVersion <= localVersion) {
                this.log("debug", "Collections are up to date.");
                return;
            }

            for (const slice of chunk(
                Object.keys(listing.versions),
                FETCH_BULK_SIZE,
            )) {
                const { objects: newCollections } =
                    await this.backend.collections(library, slice, signal);
                if (newCollections.length > 0) {
                    // Collections are pull-only: nothing in the plugin edits
                    // one locally, so the server copy always wins.
                    await this.store.transaction(
                        "rw",
                        this.store.collections,
                        async () => {
                            await this.store.collections.bulkPut(
                                newCollections.map((c) =>
                                    normalizeCollection(c, libraryID),
                                ),
                            );
                        },
                    );
                }
            }

            if (localVersion > 0) {
                const deletedKeys =
                    this.backend.deleted === undefined
                        ? // No record of deletions: whatever the complete
                          // listing lacks is gone.
                          await this.collectionsMissingFrom(
                              library,
                              libraryID,
                              signal,
                          )
                        : (
                              await this.backend.deleted(
                                  library,
                                  localVersion,
                                  signal,
                              )
                          ).collections;
                if (deletedKeys.length > 0)
                    await this.deleteCollections(libraryID, deletedKeys);
            }

            await this.store.libraries.update(libraryID, {
                collectionVersion: serverHeaderVersion,
            });
        } catch (e) {
            throw inContext(
                e,
                ZotFlowErrorCode.NETWORK_ERROR,
                "Pull Collections failed",
            );
        }
    }

    /** Stored collections a complete listing of the server does not have. */
    private async collectionsMissingFrom(
        library: LibraryRef,
        libraryID: number,
        signal?: AbortSignal,
    ): Promise<string[]> {
        const all = await this.backend.collectionVersions(library, 0, signal);
        const stored = await this.store.collections
            .where("[libraryID+key]")
            .between(...libraryRange(libraryID))
            .primaryKeys();
        return stored
            .map(([, key]) => key)
            .filter((key) => !(key in all.versions));
    }

    private async deleteCollections(libraryID: number, keys: string[]) {
        await this.store.transaction("rw", this.store.collections, async () => {
            for (const key of keys) {
                if (!(await this.store.collections.get([libraryID, key])))
                    continue;
                const family = [
                    key,
                    ...(await this.collectionDescendants(libraryID, key)),
                ];
                await this.store.collections.bulkDelete(
                    family.map((k) => [libraryID, k]),
                );
            }
        });
    }

    private async collectionDescendants(
        libraryID: number,
        key: string,
    ): Promise<string[]> {
        const out: string[] = [];
        const seen = new Set([key]);
        let frontier = [key];
        while (frontier.length > 0) {
            const next: string[] = [];
            for (const parent of frontier) {
                const children: IDBZoteroCollection[] =
                    await this.store.collections
                        .where({ libraryID, parentCollection: parent })
                        .toArray();
                for (const c of children) {
                    if (seen.has(c.key)) continue;
                    seen.add(c.key);
                    out.push(c.key);
                    next.push(c.key);
                }
            }
            frontier = next;
        }
        return out;
    }

    /* ================================================================ */
    /*  Download (§4.2)                                                 */
    /* ================================================================ */

    /**
     * Downloads every change since the cursor and moves the cursor.
     *
     * @returns whether rows remain to upload.
     */
    async download(
        libraryType: "user" | "group",
        libraryID: number,
        changedItems: ItemIdentifier[] = [],
        signal?: AbortSignal,
    ): Promise<boolean> {
        for (let restart = 0; ; restart++) {
            try {
                return await this.downloadOnce(
                    libraryType,
                    libraryID,
                    changedItems,
                    signal,
                );
            } catch (e) {
                if (!(e instanceof DownloadRestart)) {
                    throw inContext(
                        e,
                        ZotFlowErrorCode.NETWORK_ERROR,
                        "Pull Items failed",
                    );
                }
                if (restart >= MAX_DOWNLOAD_RESTARTS) {
                    throw new ZotFlowError(
                        ZotFlowErrorCode.NETWORK_ERROR,
                        "SyncEngine",
                        `Library ${libraryID} kept changing during the download; try again later`,
                    );
                }
                this.log(
                    "info",
                    `Library ${libraryID} changed during the download; restarting (${restart + 1}/${MAX_DOWNLOAD_RESTARTS})`,
                );
                await this.sleep(CONFLICT_DELAYS_S[restart]! * 1000, signal);
            }
        }
    }

    private async downloadOnce(
        libraryType: "user" | "group",
        libraryID: number,
        changedItems: ItemIdentifier[],
        signal?: AbortSignal,
    ): Promise<boolean> {
        const library = ref(libraryType, libraryID);
        const since =
            (await this.store.libraries.get(libraryID))?.itemVersion || 0;

        this.log("debug", `Pulling items from v${since}...`);

        const listing = await this.backend.itemVersions(library, since, signal);
        const v0 = listing.version;

        if (since > 0 && v0 > since && this.backend.deleted === undefined) {
            // No record of deletions: a complete listing shows them, as a
            // full sync reads it (Design canvas, Local API backend).
            await this.fullSyncOnce(
                libraryType,
                libraryID,
                changedItems,
                signal,
            );
            return this.hasUploads(libraryID);
        }

        const dueQueue = await this.dueQueueKeys(libraryID);
        const keys = await this.keysToFetch(libraryID, listing.versions);
        for (const k of dueQueue) if (!keys.includes(k)) keys.push(k);

        this.log("debug", `Found ${keys.length} items to update.`);
        const queued = await this.fetchAndProcess(
            libraryType,
            libraryID,
            keys,
            v0,
            changedItems,
            signal,
        );

        if (since > 0 && v0 > since && this.backend.deleted !== undefined) {
            const deletions = await this.backend.deleted(
                library,
                since,
                signal,
            );
            if ((deletions.version ?? v0) !== v0) throw new DownloadRestart();
            await this.processDeletions(
                libraryID,
                deletions.items,
                changedItems,
            );
        }

        await this.settleJournals(libraryID, queued);
        await this.store.libraries.update(libraryID, { itemVersion: v0 });
        this.log("debug", `Item sync finished. New Version: ${v0}`);

        return this.hasUploads(libraryID);
    }

    /** Whether rows remain to upload. */
    private async hasUploads(libraryID: number): Promise<boolean> {
        return (
            (await this.uploadCandidates(libraryID)).length > 0 ||
            (await this.pendingDeletes(libraryID)).length > 0
        );
    }

    /**
     * What a sync would download from a library now, without downloading
     * it: items changed in Zotero since the cursor that this device lacks,
     * and deletions of items it still has. Reads versions only; stores
     * nothing.
     */
    async countRemoteChanges(
        libraryType: "user" | "group",
        libraryID: number,
    ): Promise<number> {
        try {
            const library = ref(libraryType, libraryID);
            const since =
                (await this.store.libraries.get(libraryID))?.itemVersion || 0;
            const listing = await this.backend.itemVersions(library, since);
            let count = (await this.keysToFetch(libraryID, listing.versions))
                .length;
            if (since > 0 && listing.version > since) {
                const deleted =
                    this.backend.deleted === undefined
                        ? await this.itemsMissingFrom(library, libraryID)
                        : (await this.backend.deleted(library, since)).items;
                const rows = await this.store.items.bulkGet(
                    deleted.map((k): [number, string] => [libraryID, k]),
                );
                count += rows.filter(Boolean).length;
            }
            return count;
        } catch (e) {
            throw inContext(
                e,
                ZotFlowErrorCode.NETWORK_ERROR,
                `Could not check library ${libraryID} for changes`,
            );
        }
    }

    /** Synced rows a complete listing of the server does not have. */
    private async itemsMissingFrom(
        library: LibraryRef,
        libraryID: number,
    ): Promise<string[]> {
        const all = await this.backend.itemVersions(library, 0);
        const missing: string[] = [];
        await this.store.items
            .where("[libraryID+key]")
            .between(...libraryRange(libraryID))
            .each((r) => {
                if (!r.localOnly && r.version > 0 && !(r.key in all.versions))
                    missing.push(r.key);
            });
        return missing;
    }

    /** Keys from a versions listing whose newer version this device lacks. */
    private async keysToFetch(
        libraryID: number,
        versions: Record<string, number>,
    ): Promise<string[]> {
        const keys = Object.keys(versions);
        const ids = keys.map((k): [number, string] => [libraryID, k]);
        const [rows, logs, conflicts] = await Promise.all([
            this.store.items.bulkGet(ids),
            this.store.syncDeleteLog.bulkGet(ids),
            this.store.syncConflicts.bulkGet(ids),
        ]);
        return keys.filter((key, i) => {
            const v = versions[key]!;
            const conflict = conflicts[i];
            if (conflict) return v > conflict.remoteVersion;
            const row = rows[i];
            if (row) return v > row.version;
            const log = logs[i];
            if (log) return v > log.version;
            return true;
        });
    }

    /**
     * Fetches `keys` in requests of 100, each required to answer at library
     * version `v0`, and commits each answer before the next request: memory
     * stays bounded by one request, and a restarted download fetches only
     * what is not stored yet (`keysToFetch` compares stored versions; the
     * cursor still moves only once the whole download is done).
     *
     * A child whose parent is not here yet is held until the parent arrives
     * in a later request of this download; one still without its parent at
     * the end goes to the retry queue.
     *
     * @returns the keys put on the retry queue.
     */
    private async fetchAndProcess(
        libraryType: "user" | "group",
        libraryID: number,
        keys: string[],
        v0: number,
        changedItems: ItemIdentifier[],
        signal?: AbortSignal,
    ): Promise<Set<string>> {
        const library = ref(libraryType, libraryID);
        const queued = new Set<string>();
        const now = this.nowISO();
        /** Children waiting for a parent, by the parent's key. */
        const waiting = new Map<string, AnyZoteroItem[]>();
        let done = 0;
        for (const slice of chunk(keys, FETCH_BULK_SIZE)) {
            if (signal?.aborted) throw new Error("Aborted");
            // CSL-JSON from the server, stored for the citation template filters.
            const res = await this.backend.items(
                library,
                slice,
                { csljson: true },
                signal,
            );
            if ((res.version ?? v0) !== v0) throw new DownloadRestart();
            // Only what was asked for (see fetchServerCopies).
            const asked = new Set(slice);
            let batch = res.objects.filter((o) => asked.has(o.key));

            // Each round commits what it can; the children of what it
            // stored, waiting from earlier requests, go in the next round.
            while (batch.length > 0) {
                const stored = await this.processBatch(
                    libraryID,
                    sortParentsFirst(batch),
                    now,
                    changedItems,
                    waiting,
                );
                batch = stored.flatMap((key) => {
                    const children = waiting.get(key) ?? [];
                    waiting.delete(key);
                    return children;
                });
            }
            done += slice.length;
            this.reportDownload?.(done, keys.length);
        }

        // Parents that never came: retry later.
        const orphans = [...waiting.values()].flat();
        if (orphans.length > 0) {
            const stored = new Set(
                await this.processBatch(
                    libraryID,
                    sortParentsFirst(orphans),
                    now,
                    changedItems,
                    null,
                ),
            );
            for (const remote of orphans) {
                if (stored.has(remote.key)) continue;
                queued.add(remote.key);
                this.log(
                    "warn",
                    `Item ${remote.key} arrived before its parent; it will be retried later.`,
                );
            }
        }
        return queued;
    }

    /**
     * Applies downloaded objects in one transaction. An object whose parent
     * is missing is held in `waiting` (keyed by the parent) or, when
     * `waiting` is null, put on the retry queue.
     *
     * @returns the keys of the objects stored, whose waiting children can
     *   now be applied.
     */
    private async processBatch(
        libraryID: number,
        objects: AnyZoteroItem[],
        now: string,
        changedItems: ItemIdentifier[],
        waiting: Map<string, AnyZoteroItem[]> | null,
    ): Promise<string[]> {
        const outcomes = await syncTransaction(this.store, async () => {
            const writer = new SyncWriter(this.store, libraryID);
            const out: string[] = [];
            for (const remote of objects) {
                const state = await readKey(this.store, libraryID, remote.key);
                const parent = remote.data.parentItem;
                const parentExists =
                    !parent ||
                    !!(await this.store.items.get([libraryID, parent]));
                const result = onRemoteObject(state, remote, {
                    libraryID,
                    parentExists,
                    now,
                });
                out.push(result.outcome);
                const entry = await this.store.syncQueue.get([
                    libraryID,
                    remote.key,
                ]);
                if (result.outcome === "queue") {
                    if (waiting) continue;
                    await putQueueEntry(this.store, {
                        libraryID,
                        key: remote.key,
                        reason: "missing-parent",
                        tries: (entry?.tries ?? 0) + 1,
                        lastCheck: this.now(),
                    });
                    continue;
                }
                await writer.commit(remote.key, state, result.next);
                if (result.leftGroup)
                    await this.leaveGroup(
                        libraryID,
                        result.leftGroup,
                        remote.key,
                    );
                if (entry)
                    await deleteQueueEntry(this.store, libraryID, remote.key);
            }
            return out;
        });

        const stored: string[] = [];
        objects.forEach((remote, i) => {
            const outcome = outcomes[i];
            if (outcome === "queue") {
                if (!waiting) return;
                const parent = remote.data.parentItem as string;
                const list = waiting.get(parent) ?? [];
                list.push(remote);
                waiting.set(parent, list);
                return;
            }
            stored.push(remote.key);
            if (outcome !== "ignored")
                changedItems.push({ libraryID, itemKey: remote.key });
        });
        return stored;
    }

    private async leaveGroup(libraryID: number, group: string, key: string) {
        const record = await this.store.syncGroups.get([libraryID, group]);
        if (record)
            await putGroup(this.store, {
                ...record,
                members: record.members.filter((m) => m !== key),
            });
    }

    /** Queued download keys whose retry is due. */
    private async dueQueueKeys(libraryID: number): Promise<string[]> {
        const now = this.now();
        const entries = await this.store.syncQueue
            .where("[libraryID+key]")
            .between(...libraryRange(libraryID))
            .toArray();
        return entries
            .filter(
                (e) =>
                    e.reason === "missing-parent" &&
                    this.isDue(e.tries, e.lastCheck, now),
            )
            .map((e) => e.key);
    }

    private isDue(tries: number, lastCheck: number, now: number): boolean {
        const hours =
            QUEUE_INTERVALS_H[Math.min(tries, QUEUE_INTERVALS_H.length) - 1] ??
            0;
        return now - lastCheck >= hours * 3600_000;
    }

    /**
     * Applies remote deletions (§4.4). A deleted subtree with nothing
     * pending goes; one holding local changes becomes one conflict group
     * (§5.4) whose members are the changed rows and their ancestors.
     */
    private async processDeletions(
        libraryID: number,
        keys: string[],
        changedItems: ItemIdentifier[],
    ) {
        if (keys.length === 0) return;
        const deleted = new Set(keys);
        const removedRows: AnyIDBZoteroItem[] = [];

        // Keys with no row: only bookkeeping is left.
        await syncTransaction(this.store, async () => {
            const writer = new SyncWriter(this.store, libraryID);
            for (const key of keys) {
                const state = await readKey(this.store, libraryID, key);
                if (state.row) continue;
                if (
                    state.cache ||
                    state.deleteLog ||
                    state.journal ||
                    state.conflict
                ) {
                    await writer.commit(key, state, {});
                }
                await deleteQueueEntry(this.store, libraryID, key);
            }
        });

        const present = (
            await this.store.items.bulkGet(
                keys.map((k): [number, string] => [libraryID, k]),
            )
        ).filter((r): r is AnyIDBZoteroItem => !!r);
        const presentKeys = new Set(present.map((r) => r.key));
        const underDeleted = (r: AnyIDBZoteroItem) =>
            !!r.parentItem &&
            deleted.has(r.parentItem) &&
            presentKeys.has(r.parentItem);
        const roots = present.filter((r) => !underDeleted(r));
        // A parentItem cycle among the deleted rows has no root of its own:
        // its first row stands in, and the cascade takes the rest (a full
        // listing reports every member of the cycle missing at once).
        const rowOf = new Map(present.map((r) => [r.key, r]));
        const rootKeys = new Set(roots.map((r) => r.key));
        for (const r of present) {
            const seen = new Set<string>();
            let k: string | undefined = r.key;
            while (k !== undefined && !rootKeys.has(k) && !seen.has(k)) {
                seen.add(k);
                const row = rowOf.get(k);
                k = row && underDeleted(row) ? row.parentItem : undefined;
            }
            if (k !== undefined && seen.has(k) && !rootKeys.has(k)) {
                rootKeys.add(k);
                roots.push(rowOf.get(k)!);
            }
        }

        for (const root of roots) {
            // The top-level item that survives, for its source note.
            const survivor = root.parentItem
                ? await this.topLevelAncestor(libraryID, root.parentItem)
                : undefined;
            const removed = await syncTransaction(this.store, async () => {
                const writer = new SyncWriter(this.store, libraryID);
                const rootState = await readKey(
                    this.store,
                    libraryID,
                    root.key,
                );
                if (!rootState.row || isLocalRecreation(rootState)) return [];

                const subtree = [
                    rootState.row,
                    ...(await getDescendants(this.store, libraryID, root.key)),
                ];
                const states = new Map<string, KeyState>();
                for (const r of subtree)
                    states.set(
                        r.key,
                        await readKey(this.store, libraryID, r.key),
                    );
                const rowOf = new Map(subtree.map((r) => [r.key, r]));

                const members = new Set<string>();
                for (const r of subtree) {
                    if (!hasPendingChanges(states.get(r.key)!)) continue;
                    // The changed row and every ancestor up to the root,
                    // kept so it can be restored with them.
                    for (
                        let k: string | undefined = r.key;
                        k && rowOf.has(k) && !members.has(k);
                        k = rowOf.get(k)?.parentItem
                    ) {
                        members.add(k);
                        if (k === root.key) break;
                    }
                }

                const gone: AnyIDBZoteroItem[] = [];
                const now = this.nowISO();
                for (const r of subtree) {
                    const state = states.get(r.key)!;
                    if (members.has(r.key)) {
                        const old = state.conflict?.group;
                        if (old && old !== root.key)
                            await this.leaveGroup(libraryID, old, r.key);
                        await writer.commit(
                            r.key,
                            state,
                            joinGroup(state, libraryID, r.key, root.key, now),
                        );
                    } else if (r.localOnly && members.has(r.parentItem)) {
                        // A local-only row under a kept member stays with it.
                    } else {
                        if (state.conflict?.group)
                            await this.leaveGroup(
                                libraryID,
                                state.conflict.group,
                                r.key,
                            );
                        await writer.commit(r.key, state, {});
                        await deleteQueueEntry(this.store, libraryID, r.key);
                        gone.push(r);
                    }
                }

                if (members.size > 0) {
                    const existing = await this.store.syncGroups.get([
                        libraryID,
                        root.key,
                    ]);
                    await putGroup(this.store, {
                        libraryID,
                        id: root.key,
                        root: root.key,
                        members: [
                            ...new Set([
                                ...(existing?.members ?? []),
                                ...members,
                            ]),
                        ],
                    });
                    this.log(
                        "warn",
                        `${root.key} was deleted in Zotero but holds local changes; kept as a conflict.`,
                    );
                }
                return gone;
            });

            removedRows.push(...removed);
            if (removed.length > 0) {
                this.log(
                    "debug",
                    `Deleted ${root.key} and ${removed.length - 1} descendants.`,
                );
                if (survivor)
                    changedItems.push({ libraryID, itemKey: survivor });
            }
        }

        // File I/O never runs inside a Dexie transaction.
        if (removedRows.length > 0) {
            // What goes with the rows (image files) never fails the sync.
            try {
                await this.onItemsRemoved(libraryID, removedRows);
            } catch (e) {
                this.log(
                    "warn",
                    `Cleaning up after ${removedRows.length} removed items failed`,
                    { error: e },
                );
            }
        }
    }

    private async topLevelAncestor(
        libraryID: number,
        key: string,
    ): Promise<string | undefined> {
        const seen = new Set<string>();
        let row = await this.store.items.get([libraryID, key]);
        while (row?.parentItem && !seen.has(row.key)) {
            seen.add(row.key);
            row = await this.store.items.get([libraryID, row.parentItem]);
        }
        return row?.key;
    }

    /**
     * After a complete download, a write still in the journal did not land:
     * if it had, the download would have returned its object (§4.5).
     */
    private async settleJournals(libraryID: number, skip: Set<string>) {
        const journals = await this.store.uploadJournal
            .where("[libraryID+key]")
            .between(...libraryRange(libraryID))
            .toArray();
        if (journals.length === 0) return;
        await syncTransaction(this.store, async () => {
            const writer = new SyncWriter(this.store, libraryID);
            for (const j of journals) {
                if (skip.has(j.key)) continue;
                const state = await readKey(this.store, libraryID, j.key);
                if (!state.journal) continue;
                const next = settleJournal(state);
                await writer.commit(j.key, state, next);
                const group = state.conflict?.group;
                if (group && !next.conflict)
                    await this.leaveGroup(libraryID, group, j.key);
            }
        });
    }

    /* ================================================================ */
    /*  Full sync (§4.7)                                                */
    /* ================================================================ */

    /**
     * Compares every object with the server: after an object-level 404/412,
     * or when local data exists without a cursor.
     */
    async fullSync(
        libraryType: "user" | "group",
        libraryID: number,
        changedItems: ItemIdentifier[] = [],
        signal?: AbortSignal,
    ): Promise<void> {
        for (let restart = 0; ; restart++) {
            try {
                await this.fullSyncOnce(
                    libraryType,
                    libraryID,
                    changedItems,
                    signal,
                );
                return;
            } catch (e) {
                if (!(e instanceof DownloadRestart)) {
                    throw inContext(
                        e,
                        ZotFlowErrorCode.NETWORK_ERROR,
                        "Full sync failed",
                    );
                }
                if (restart >= MAX_DOWNLOAD_RESTARTS) {
                    throw new ZotFlowError(
                        ZotFlowErrorCode.NETWORK_ERROR,
                        "SyncEngine",
                        `Library ${libraryID} kept changing during the full sync; try again later`,
                    );
                }
                await this.sleep(CONFLICT_DELAYS_S[restart]! * 1000, signal);
            }
        }
    }

    private async fullSyncOnce(
        libraryType: "user" | "group",
        libraryID: number,
        changedItems: ItemIdentifier[],
        signal?: AbortSignal,
    ) {
        this.log("info", `Full sync of library ${libraryID}`);
        const library = ref(libraryType, libraryID);
        const listing = await this.backend.itemVersions(library, 0, signal);
        const versions = listing.versions;
        const v0 = listing.version;

        const keys = await this.keysToFetch(libraryID, versions);
        const queued = await this.fetchAndProcess(
            libraryType,
            libraryID,
            keys,
            v0,
            changedItems,
            signal,
        );

        // Rows the server does not have: deleted remotely. On the Web, whose
        // deletion log may have expired, a row with unsynced changes and
        // nothing deleted above it is created again instead. A server with
        // no deletion record (Local) answers with its complete, current
        // listing: missing there is deleted there, and a changed row becomes
        // a conflict as on the Web (decision of 2026-12-06).
        // Streamed: only the few fields needed are kept, not every row.
        const missing: Pick<
            AnyIDBZoteroItem,
            "key" | "parentItem" | "synced"
        >[] = [];
        await this.store.items
            .where("[libraryID+key]")
            .between(...libraryRange(libraryID))
            .each((r) => {
                if (!r.localOnly && r.version > 0 && !(r.key in versions)) {
                    missing.push({
                        key: r.key,
                        parentItem: r.parentItem,
                        synced: r.synced,
                    });
                }
            });
        const missingKeys = new Set(missing.map((r) => r.key));
        const recreate: string[] = [];
        const removed: string[] = [];
        for (const r of missing) {
            const state = await readKey(this.store, libraryID, r.key);
            // Its deletion is known and waits on the user: a later listing
            // that still lacks it is no news (Local lists it every time).
            if (state.conflict?.kind === "remote-deleted") continue;
            const underMissing = r.parentItem && missingKeys.has(r.parentItem);
            if (
                this.backend.deleted !== undefined &&
                r.synced === 0 &&
                !state.conflict &&
                !underMissing
            )
                recreate.push(r.key);
            else removed.push(r.key);
        }
        if (recreate.length > 0) {
            await syncTransaction(this.store, async () => {
                const writer = new SyncWriter(this.store, libraryID);
                for (const key of recreate)
                    await writer.update(key, markForRecreation);
            });
        }
        await this.processDeletions(libraryID, removed, changedItems);

        // Pending deletes the server no longer has anything to apply to. A
        // server without a deletion record still shows them by their absence.
        const deletedRemotely = new Set<string>();
        if (this.backend.deleted !== undefined) {
            const deletions = await this.backend.deleted(library, 0, signal);
            if ((deletions.version ?? v0) !== v0) throw new DownloadRestart();
            for (const key of deletions.items) deletedRemotely.add(key);
        }
        const logs = await this.store.syncDeleteLog
            .where("[libraryID+key]")
            .between(...libraryRange(libraryID))
            .toArray();
        const settled = logs.filter(
            (l) => deletedRemotely.has(l.key) || !(l.key in versions),
        );
        if (settled.length > 0) {
            await syncTransaction(this.store, async () => {
                const writer = new SyncWriter(this.store, libraryID);
                for (const l of settled) {
                    const state = await readKey(this.store, libraryID, l.key);
                    if (!state.row) await writer.commit(l.key, state, {});
                }
            });
        }

        await this.settleJournals(libraryID, queued);
        await this.store.libraries.update(libraryID, {
            itemVersion: v0,
            needsFullSync: false,
        });
    }

    /* ================================================================ */
    /*  Upload (§4.6)                                                   */
    /* ================================================================ */

    /**
     * Rows to upload, parents first: unsynced, not in conflict, no write of
     * unknown outcome, not waiting on the retry queue, and not under a new
     * item that cannot be created yet.
     */
    private async uploadCandidates(
        libraryID: number,
    ): Promise<AnyIDBZoteroItem[]> {
        const dirty = await this.store.items
            .where("[libraryID+syncStatus]")
            .anyOf([
                [libraryID, "created"],
                [libraryID, "updated"],
            ])
            .toArray();
        if (dirty.length === 0) return [];

        const hasNotesAccess = await this.libraries.hasNotesAccess(libraryID);
        const ids = dirty.map((r): [number, string] => [libraryID, r.key]);
        const [journals, queue] = await Promise.all([
            this.store.uploadJournal.bulkGet(ids),
            this.store.syncQueue.bulkGet(ids),
        ]);
        const now = this.now();
        let heldNotes = 0;
        const eligible = dirty.filter((r, i) => {
            if (journals[i]) return false;
            const q = queue[i];
            if (q && !this.isDue(q.tries, q.lastCheck, now)) return false;
            if (!hasNotesAccess && r.itemType === "note") {
                heldNotes++;
                return false;
            }
            return true;
        });
        if (heldNotes > 0) {
            this.log(
                "warn",
                `Skipping ${heldNotes} dirty note item(s) on push for library ${libraryID} (no notes permission).`,
            );
        }

        // A child of a new item can be created only after it; if the parent
        // is held back, so is the child.
        const eligibleKeys = new Set(eligible.map((r) => r.key));
        const depthOf = new Map<string, number>();
        const blocked = async (r: AnyIDBZoteroItem): Promise<boolean> => {
            let parentKey = r.parentItem;
            let depth = 0;
            const seen = new Set([r.key]);
            while (parentKey && !seen.has(parentKey)) {
                seen.add(parentKey);
                depth++;
                const parent = await this.store.items.get([
                    libraryID,
                    parentKey,
                ]);
                if (!parent) break;
                if (parent.version === 0 && !eligibleKeys.has(parent.key))
                    return true;
                parentKey = parent.parentItem;
            }
            depthOf.set(r.key, depth);
            return false;
        };
        const out: AnyIDBZoteroItem[] = [];
        for (const r of eligible) if (!(await blocked(r))) out.push(r);
        return out.sort(
            (a, b) =>
                (depthOf.get(a.key) ?? 0) - (depthOf.get(b.key) ?? 0) ||
                a.key.localeCompare(b.key),
        );
    }

    private async pendingDeletes(libraryID: number): Promise<string[]> {
        const logs = await this.store.syncDeleteLog
            .where("[libraryID+key]")
            .between(...libraryRange(libraryID))
            .toArray();
        if (logs.length === 0) return [];
        const conflicts = await this.store.syncConflicts.bulkGet(
            logs.map((l): [number, string] => [libraryID, l.key]),
        );
        return logs.filter((_, i) => !conflicts[i]).map((l) => l.key);
    }

    /** Uploads unsynced rows, then pending deletes, along one precondition chain. */
    async upload(
        libraryType: "user" | "group",
        libraryID: number,
        signal?: AbortSignal,
    ): Promise<UploadOutcome> {
        if (!this.backend.capabilities.write) {
            throw new ZotFlowError(
                ZotFlowErrorCode.CONFIG_MISSING,
                "SyncEngine",
                "This connection cannot upload changes.",
            );
        }
        const candidates = await this.uploadCandidates(libraryID);
        const deletes = await this.pendingDeletes(libraryID);
        if (candidates.length === 0 && deletes.length === 0) return "nothing";

        this.log(
            "debug",
            `Pushing changes: ${deletes.length} deletions, ${candidates.length} upserts.`,
        );

        let version =
            (await this.store.libraries.get(libraryID))?.itemVersion || 0;
        let fullSyncNeeded = false;
        let restart = false;
        const library = ref(libraryType, libraryID);

        for (const batch of chunk(
            candidates.map((r) => r.key),
            WRITE_BULK_SIZE,
        )) {
            if (signal?.aborted) throw new Error("Aborted");

            // Built from the rows as they are now, not as they were listed.
            const now = this.nowISO();
            const sent = await syncTransaction(this.store, async () => {
                const writer = new SyncWriter(this.store, libraryID);
                const out: {
                    key: string;
                    payload: WriteObject;
                    revision: number;
                    data: ItemDataJSON;
                }[] = [];
                for (const key of batch) {
                    const state = await readKey(this.store, libraryID, key);
                    const row = state.row;
                    if (
                        !row ||
                        row.synced === 1 ||
                        row.localOnly ||
                        state.conflict ||
                        state.journal
                    )
                        continue;
                    if (row.parentItem) {
                        const parent = await this.store.items.get([
                            libraryID,
                            row.parentItem,
                        ]);
                        if (
                            parent?.version === 0 &&
                            !out.some((o) => o.key === parent.key)
                        )
                            continue;
                    }
                    const { next, payload } = beforeSend(state, key, now);
                    await writer.commit(key, state, next);
                    out.push({
                        key,
                        payload,
                        revision: next.journal!.revision,
                        data: next.journal!.sent,
                    });
                }
                return out;
            });
            if (sent.length === 0) continue;

            let written;
            try {
                written = await this.backend.writeItems(
                    library,
                    sent.map((s) => s.payload),
                    version,
                    signal,
                );
            } catch (e) {
                const status = backendStatus(e);
                // An HTTP error answer means nothing in the request was
                // applied; a dropped connection leaves it unknown, and the
                // journal keeps the question for the next download.
                if (status >= 400)
                    await this.dropJournals(
                        libraryID,
                        sent.map((s) => s.key),
                    );
                if (status === 412) {
                    this.log(
                        "warn",
                        "Library modified during push (412). Retry needed.",
                    );
                    return "library-conflict";
                }
                throw e;
            }

            version = written.version ?? version;
            const body = written.response;
            const followUps: { key: string; followUp: FollowUp }[] = [];
            const doneAt = this.nowISO();
            await syncTransaction(this.store, async () => {
                const writer = new SyncWriter(this.store, libraryID);
                for (let i = 0; i < sent.length; i++) {
                    const { key, revision, data } = sent[i]!;
                    const slot = String(i);
                    let result: WriteResult;
                    const echo = body.successful?.[slot];
                    if (echo) result = { type: "success", echo };
                    else if (body.unchanged?.[slot] !== undefined)
                        result = { type: "unchanged" };
                    else {
                        const f = body.failed?.[slot];
                        result = {
                            type: "failed",
                            code: f?.code ?? 500,
                            message: f?.message ?? "No result",
                        };
                    }

                    if (result.type === "success" && result.echo.key !== key) {
                        await this.adoptServerKey(
                            writer,
                            libraryID,
                            key,
                            result.echo,
                        );
                        await deleteQueueEntry(this.store, libraryID, key);
                        continue;
                    }
                    const state = await readKey(this.store, libraryID, key);
                    const { next, followUp } = afterWrite(
                        state,
                        { revision, data },
                        result,
                        libraryID,
                        doneAt,
                    );
                    await writer.commit(key, state, next);
                    if (result.type === "failed") {
                        this.log("warn", `Item failed ${key}:`, {
                            error: result,
                        });
                    } else {
                        // Written: an earlier failure's retry entry is done.
                        await deleteQueueEntry(this.store, libraryID, key);
                    }
                    if (followUp !== "none") followUps.push({ key, followUp });
                }
                await this.store.libraries.update(libraryID, {
                    itemVersion: version,
                });
            });

            const refused: string[] = [];
            for (const { key, followUp } of followUps) {
                switch (followUp) {
                    case "full-sync":
                        fullSyncNeeded = true;
                        break;
                    case "missing-parent":
                        if (await this.recreateMissingParent(libraryID, key))
                            restart = true;
                        break;
                    case "refused":
                        refused.push(key);
                        break;
                    case "retry-later": {
                        const entry = await this.store.syncQueue.get([
                            libraryID,
                            key,
                        ]);
                        await syncTransaction(this.store, () =>
                            putQueueEntry(this.store, {
                                libraryID,
                                key,
                                reason: "server-error",
                                tries: (entry?.tries ?? 0) + 1,
                                lastCheck: this.now(),
                            }),
                        );
                        break;
                    }
                }
            }
            if (refused.length > 0)
                await this.fetchServerCopies(
                    libraryType,
                    libraryID,
                    refused,
                    signal,
                );
        }

        if (fullSyncNeeded) {
            await syncTransaction(this.store, () =>
                setNeedsFullSync(this.store, libraryID, true),
            );
            return "object-conflict";
        }
        if (restart) return "restart";

        // Pending deletes, re-read now: some may have been resolved meanwhile.
        for (const batch of chunk(
            await this.pendingDeletes(libraryID),
            DELETE_BULK_SIZE,
        )) {
            if (signal?.aborted) throw new Error("Aborted");
            let deleted;
            try {
                deleted = await this.backend.deleteItems(
                    library,
                    batch,
                    version,
                    signal,
                );
            } catch (e) {
                if (backendStatus(e) === 412) {
                    this.log(
                        "warn",
                        "Library modified during delete (412). Retry needed.",
                    );
                    return "library-conflict";
                }
                throw e;
            }
            version = deleted.version ?? version;
            await syncTransaction(this.store, async () => {
                const writer = new SyncWriter(this.store, libraryID);
                for (const key of batch) {
                    const state = await readKey(this.store, libraryID, key);
                    if (state.row || state.conflict) continue;
                    await writer.commit(key, state, {});
                    this.log("debug", `Successfully deleted: ${key}`);
                }
                await this.store.libraries.update(libraryID, {
                    itemVersion: version,
                });
            });
        }

        return "success";
    }

    /** Clears the journal of writes known not to have been applied. */
    private async dropJournals(libraryID: number, keys: string[]) {
        await syncTransaction(this.store, async () => {
            const writer = new SyncWriter(this.store, libraryID);
            for (const key of keys) {
                const state = await readKey(this.store, libraryID, key);
                if (state.journal)
                    await writer.commit(key, state, {
                        ...state,
                        journal: undefined,
                    });
            }
        });
    }

    /** The server stored a create under another key: move the row there. */
    private async adoptServerKey(
        writer: SyncWriter,
        libraryID: number,
        key: string,
        echo: AnyZoteroItem,
    ) {
        const state = await readKey(this.store, libraryID, key);
        await writer.commit(key, state, {});
        const target = await readKey(this.store, libraryID, echo.key);
        await writer.commit(echo.key, target, {
            row: fromServer(echo, libraryID, state.row),
        });
    }

    /**
     * A write failed because the server lacks the parent. If the parent is
     * here and clean, it was deleted remotely without this device seeing it:
     * create it again (§4.6).
     */
    private async recreateMissingParent(
        libraryID: number,
        key: string,
    ): Promise<boolean> {
        return syncTransaction(this.store, async () => {
            const row = await this.store.items.get([libraryID, key]);
            if (!row?.parentItem) return false;
            const state = await readKey(this.store, libraryID, row.parentItem);
            if (!state.row && !state.deleteLog) {
                // The parent exists nowhere (1.6.6 dropped only its row when
                // it accepted a remote deletion): nothing to recreate it
                // from. Without a conflict the write would be refused again
                // on every upload round.
                const child = await readKey(this.store, libraryID, key);
                if (child.conflict) return false;
                await new SyncWriter(this.store, libraryID).commit(key, child, {
                    ...child,
                    conflict: {
                        libraryID,
                        key,
                        kind: "refused",
                        remoteVersion: 0,
                        fields: [],
                        error: "Its parent item no longer exists in Zotero.",
                        orphan: true,
                        createdAt: this.nowISO(),
                    },
                });
                this.log(
                    "warn",
                    `Parent ${row.parentItem} of ${key} exists nowhere; listed as a conflict.`,
                );
                return false;
            }
            if (!state.row || state.row.synced === 0 || state.conflict)
                return false;
            const writer = new SyncWriter(this.store, libraryID);
            await writer.commit(
                row.parentItem,
                state,
                markForRecreation(state),
            );
            this.log(
                "warn",
                `Parent ${row.parentItem} of ${key} is missing on the server; recreating it.`,
            );
            return true;
        });
    }

    /**
     * Stores the server's copies on refused writes' conflicts, for Accept
     * Remote. Best-effort: a copy that cannot be fetched now is fetched by
     * a later sync (see `fetchMissingServerCopies`).
     */
    private async fetchServerCopies(
        libraryType: "user" | "group",
        libraryID: number,
        keys: string[],
        signal?: AbortSignal,
    ) {
        for (const slice of chunk(keys, FETCH_BULK_SIZE)) {
            let remotes: AnyZoteroItem[];
            try {
                const res = await this.backend.items(
                    ref(libraryType, libraryID),
                    slice,
                    { csljson: false },
                    signal,
                );
                // Only objects with a requested key: the server ignores an
                // `itemKey` filter it cannot parse (an invalid key) and
                // answers with other items (measured on api.zotero.org).
                const asked = new Set(slice);
                remotes = res.objects.filter((o) => asked.has(o.key));
            } catch (e) {
                if (signal?.aborted) throw e;
                this.log(
                    "warn",
                    `Could not fetch the server copy of ${slice.join(", ")}`,
                    { error: e },
                );
                continue;
            }
            if (remotes.length === 0) continue;
            await syncTransaction(this.store, async () => {
                const writer = new SyncWriter(this.store, libraryID);
                for (const remote of remotes) {
                    const state = await readKey(
                        this.store,
                        libraryID,
                        remote.key,
                    );
                    if (state.conflict?.kind !== "refused") continue;
                    await writer.commit(remote.key, state, {
                        ...state,
                        conflict: {
                            ...state.conflict,
                            remote: structuredClone(
                                remote.data as unknown as ItemDataJSON,
                            ),
                            remoteVersion: remote.version,
                        },
                    });
                }
            });
        }
    }

    /**
     * Refused writes whose conflict lacks the server's copy — its fetch
     * failed, or the conflict came from v6, which kept none — get it now:
     * without it Accept Remote is unavailable.
     */
    private async fetchMissingServerCopies(
        libraryType: "user" | "group",
        libraryID: number,
        signal?: AbortSignal,
    ) {
        const conflicts = await this.store.syncConflicts
            .where("[libraryID+key]")
            .between(...libraryRange(libraryID))
            .toArray();
        const refused = conflicts.filter(
            (c) => c.kind === "refused" && !c.remote && !c.orphan,
        );
        if (refused.length === 0) return;
        const rows = await this.store.items.bulkGet(
            refused.map((c): [number, string] => [libraryID, c.key]),
        );
        // A create the server never had has no copy to fetch.
        const keys = refused
            .filter((_, i) => (rows[i]?.version ?? 0) > 0)
            .map((c) => c.key);
        if (keys.length > 0)
            await this.fetchServerCopies(libraryType, libraryID, keys, signal);
    }
}
