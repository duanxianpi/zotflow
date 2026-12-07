import { markSynced } from "modules/store/worker";
import { pullCollections } from "modules/sync/worker/collections";
import {
    countRemoteChanges,
    download,
    fullSync,
} from "modules/sync/worker/download";
import { CONFLICT_DELAYS_S, LibraryRun } from "modules/sync/worker/library-run";
import { fetchMissingServerCopies } from "modules/sync/worker/server-copies";
import { hasUploads } from "modules/sync/worker/upload-candidates";
import { upload } from "modules/sync/worker/upload";
import { errorMessage, ZotFlowError, ZotFlowErrorCode } from "common/error";
import { abortableSleep, waitAtMost } from "common/timers";

import type { LibraryRef } from "modules/backend/worker";
import type { LibrarySyncMode } from "modules/library/core/modes";
import type {
    ItemIdentifier,
    LibraryFailure,
    SyncResult,
} from "modules/sync/core/sync";
import type {
    LibraryRunDeps,
    LibraryRunOptions,
} from "modules/sync/worker/library-run";
import type { UploadOutcome } from "modules/sync/worker/upload";

/** Upload/download rounds per library per sync (Zotero's `maxUploadTries`). */
const MAX_SYNC_ATTEMPTS = 5;

/** How a library's sync ended; what keeps its changes from being uploaded. */
type LibraryOutcome = "done" | "uploads-blocked" | "uploads-refused";

/** What the engine works with; one engine serves one connection. */
export interface SyncEngineDeps
    extends
        Pick<LibraryRunDeps, "store" | "backend" | "libraries" | "log">,
        Partial<Pick<LibraryRunDeps, "onItemsRemoved">> {
    /**
     * A sync of the library is over and stored something views show. Called
     * however the sync ended: what it stored before a failure or a cancel
     * stays, and no later sync reports it.
     */
    onChanged?: (libraryID: number) => void;
}

/** Options a test may override. */
export interface SyncEngineOptions {
    /** Waits `ms`, rejecting if `signal` aborts. Tests pass a no-op. */
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    /** The clock (epoch ms), for the retry queue. */
    now?: () => number;
}

/**
 * Bidirectional sync engine, after Zotero's (docs/sync-architecture.md §4):
 * per library, upload first and download after; a download is consistent
 * (one library version throughout) and moves the cursor only when complete.
 * The engine decides which library syncs when and in what order its phases
 * run; `collections.ts`, `download.ts` and `upload.ts` are the phases. Every
 * decision is a pure function in `modules/store/core/decide.ts`, applied in a
 * Dexie transaction that re-reads the object's state first. It reads and
 * writes Zotero only through its backend.
 */
export class SyncEngine {
    private readonly deps: LibraryRunDeps;
    private readonly onChanged: NonNullable<SyncEngineDeps["onChanged"]>;
    /**
     * The sync running on each library. Two sync tasks may overlap (one for
     * all libraries, one for a single library); a library is synced by one
     * at a time, or one could settle the other's in-flight writes as lost.
     */
    private libraryLocks = new Map<number, Promise<void>>();

    constructor(deps: SyncEngineDeps, options: SyncEngineOptions = {}) {
        this.deps = {
            store: deps.store,
            backend: deps.backend,
            libraries: deps.libraries,
            log: deps.log,
            onItemsRemoved: deps.onItemsRemoved ?? (() => Promise.resolve()),
            sleep: options.sleep ?? abortableSleep,
            now: options.now ?? (() => Date.now()),
        };
        this.onChanged = deps.onChanged ?? (() => undefined);
    }

    /** One sync of `library`, for its phases to work with. */
    run(library: LibraryRef, options?: LibraryRunOptions): LibraryRun {
        return new LibraryRun(this.deps, library, options);
    }

    /** What a sync would download from a library now (see `download.ts`). */
    countRemoteChanges(library: LibraryRef): Promise<number> {
        return countRemoteChanges(this.run(library));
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
            uploadsRefused: [],
        };
        if (signal?.aborted) return nothing;

        // Desktop Zotero is on this device: no network needed.
        if (this.deps.backend.kind === "web" && !navigator.onLine) {
            throw new ZotFlowError(
                ZotFlowErrorCode.NETWORK_ERROR,
                "SyncEngine",
                "Device is offline",
            );
        }

        const libraries = await this.deps.libraries.syncOrder();
        const syncs = async (id: number) => {
            return (
                (await this.deps.libraries.mode(id)) !== "ignored" &&
                (await this.deps.store.libraries.get(id)) !== undefined
            );
        };
        const activeLibraries: number[] = [];
        if (libraryId !== undefined) {
            if (await syncs(libraryId)) {
                activeLibraries.push(libraryId);
            } else {
                this.deps.log(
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
        const uploadsRefused: LibraryFailure[] = [];
        const syncedLibraryIDs: number[] = [];
        const changedItems: ItemIdentifier[] = [];

        this.deps.log("debug", "Starting sync");

        try {
            const totalLibs = activeLibraries.length;
            for (let i = 0; i < activeLibraries.length; i++) {
                const libKey = activeLibraries[i]!;
                if (signal?.aborted) throw new Error("Aborted");
                const lib = await this.deps.store.libraries.get(libKey);
                if (!lib) continue;

                onProgress?.(i, totalLibs, `Syncing library: ${lib.name}`);
                const run = this.run(
                    { type: lib.type, id: libKey },
                    {
                        signal,
                        changedItems,
                        onDownload: (done, total) =>
                            onProgress?.(
                                i,
                                totalLibs,
                                `Syncing library: ${lib.name} (${done}/${total} items)`,
                            ),
                    },
                );

                try {
                    const outcome = await this.withLibraryLock(
                        libKey,
                        signal,
                        async () => {
                            // Read only now: it may have changed while
                            // another sync held the library.
                            const mode = await this.deps.libraries.mode(libKey);
                            if (mode === "ignored") return "ignored";
                            syncedLibraryIDs.push(libKey);
                            try {
                                return await this.syncLibrary(run, mode);
                            } finally {
                                if (run.touched) this.onChanged(libKey);
                            }
                        },
                    );
                    if (outcome === "ignored") continue;
                    if (outcome === "uploads-blocked") {
                        uploadsBlocked.push(libKey);
                    }
                    if (outcome === "uploads-refused") {
                        uploadsRefused.push({
                            libraryID: libKey,
                            name: lib.name,
                            message: run.refusal ?? "",
                        });
                    }
                    await markSynced(
                        this.deps.store,
                        libKey,
                        new Date().toISOString().split(".")[0] + "Z",
                    );
                    successCount++;
                } catch (error: unknown) {
                    if (signal?.aborted) throw error;
                    const message = errorMessage(error);
                    failures.push({
                        libraryID: libKey,
                        name: lib.name,
                        message,
                    });
                    this.deps.log(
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
                syncedLibraryIDs,
                uploadsBlocked,
                uploadsRefused,
            };
        } catch (error) {
            this.deps.log("error", errorMessage(error), { error });
            throw error;
        } finally {
            this.deps.log("info", "Sync finished.");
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
                this.deps.log(
                    "info",
                    `Library ${libraryID} is already syncing; waiting for it to finish`,
                );
                await waitAtMost(prev, { signal });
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
     * the outcome says so when there are any. So is one whose server
     * refuses the upload as a whole (a group only its admins may edit).
     */
    async syncLibrary(
        run: LibraryRun,
        mode: LibrarySyncMode,
    ): Promise<LibraryOutcome> {
        const { libraryID, signal, store, backend, log } = run;
        await pullCollections(run);
        await fetchMissingServerCopies(run);

        const lib = await store.libraries.get(libraryID);
        const hasLocalData =
            (await store.items
                .where("[libraryID+key]")
                .between(...run.range)
                .count()) > 0;
        if (lib?.needsFullSync || (!lib?.itemVersion && hasLocalData)) {
            await fullSync(run);
        }

        if (mode !== "bidirectional") {
            await download(run);
            return "done";
        }

        const downloadOnly = async (
            waiting: "uploads-blocked" | "uploads-refused",
        ) => {
            await download(run);
            return (await hasUploads(run)) ? waiting : "done";
        };
        if (!backend.capabilities.write) return downloadOnly("uploads-blocked");

        for (let attempt = 0; attempt < MAX_SYNC_ATTEMPTS; attempt++) {
            if (signal?.aborted) throw new Error("Aborted");
            let outcome: UploadOutcome;
            try {
                outcome = await upload(run);
            } catch (error) {
                // Zotero refused the write key mid-sync: the backend stops
                // writing, and the download goes on.
                if (backend.capabilities.write) throw error;
                return downloadOnly("uploads-blocked");
            }
            switch (outcome) {
                case "success":
                case "nothing": {
                    const more = await download(run);
                    if (!more) return "done";
                    break;
                }
                case "library-conflict":
                    log(
                        "info",
                        `Library ${libraryID} changed during upload (412, attempt ${attempt + 1}/${MAX_SYNC_ATTEMPTS}); downloading before retrying`,
                    );
                    if (attempt > 0)
                        await run.sleep(
                            CONFLICT_DELAYS_S[attempt - 1]! * 1000,
                            signal,
                        );
                    await download(run);
                    break;
                case "object-conflict":
                    await fullSync(run);
                    break;
                case "restart":
                    break;
                case "refused":
                    // No further upload this time: it would be refused too.
                    log(
                        "warn",
                        `Library ${libraryID} takes no changes now; downloading only. ${run.refusal ?? ""}`,
                    );
                    return downloadOnly("uploads-refused");
            }
        }
        log(
            "warn",
            `Library ${libraryID}: changes still waiting after ${MAX_SYNC_ATTEMPTS} rounds; they will sync next time.`,
        );
        return "done";
    }
}
