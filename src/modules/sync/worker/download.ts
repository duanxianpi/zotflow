/**
 * Downloading one library's items (docs/sync-architecture.md §4.2): what
 * changed since the cursor, or everything (a full sync, §4.7). Either reads
 * the library at one version throughout and moves the cursor only at the
 * end.
 */
import {
    markForRecreation,
    onRemoteObject,
    settleJournal,
} from "modules/store/core/decide";
import { readKey } from "modules/store/worker";
import { processDeletions } from "modules/sync/worker/deletions";
import {
    assertNotBehind,
    chunk,
    CONFLICT_DELAYS_S,
    FETCH_BULK_SIZE,
    inContext,
} from "modules/sync/worker/library-run";
import { dueQueueKeys, queuedOrphans } from "modules/sync/worker/retry-queue";
import { hasUploads } from "modules/sync/worker/upload-candidates";
import { ZotFlowError, ZotFlowErrorCode } from "common/error";

import type { AnyIDBZoteroItem } from "modules/store/core/schema";
import type { LibraryRun } from "modules/sync/worker/library-run";
import type { AnyZoteroItem } from "common/zotero/api";

/** Restarts of a download whose library changed mid-way before the library's sync fails. */
const MAX_DOWNLOAD_RESTARTS = 3;

/** The library changed while a download was reading it: start the download again. */
class DownloadRestart extends Error {}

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
 * Downloads every change since the cursor and moves the cursor.
 *
 * @returns whether rows remain to upload.
 */
export async function download(run: LibraryRun): Promise<boolean> {
    const { libraryID } = run;
    for (let restart = 0; ; restart++) {
        try {
            return await downloadOnce(run);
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
            run.log(
                "info",
                `Library ${libraryID} changed during the download; restarting (${restart + 1}/${MAX_DOWNLOAD_RESTARTS})`,
            );
            await run.sleep(CONFLICT_DELAYS_S[restart]! * 1000, run.signal);
        }
    }
}

async function downloadOnce(run: LibraryRun): Promise<boolean> {
    const { libraryID, signal } = run;
    const libState = await run.store.libraries.get(libraryID);
    const since = libState?.itemVersion || 0;

    run.log("debug", `Pulling items from v${since}...`);

    const listing = await run.backend.itemVersions(run.library, since, signal);
    const v0 = listing.version;
    assertNotBehind(libState, v0);

    if (since > 0 && v0 > since && run.backend.deleted === undefined) {
        // No record of deletions: a complete listing shows them, as a
        // full sync reads it (Design canvas, Local API backend).
        await fullSyncOnce(run);
        return hasUploads(run);
    }

    const dueQueue = await dueQueueKeys(run);
    const keys = await keysToFetch(run, listing.versions);
    for (const k of dueQueue) if (!keys.includes(k)) keys.push(k);

    run.log("debug", `Found ${keys.length} items to update.`);
    const queued = await fetchAndProcess(run, keys, v0);

    if (since > 0 && v0 > since && run.backend.deleted !== undefined) {
        const deletions = await run.backend.deleted(run.library, since, signal);
        if (deletions.version !== v0) throw new DownloadRestart();
        await processDeletions(run, deletions.items);
    }

    await finishDownload(run, v0, queued);
    run.log("debug", `Item sync finished. New Version: ${v0}`);

    return hasUploads(run);
}

/**
 * What a sync would download from a library now, without downloading
 * it: items changed in Zotero since the cursor that this device lacks,
 * and deletions of items it still has. Reads versions only; stores
 * nothing.
 */
export async function countRemoteChanges(run: LibraryRun): Promise<number> {
    const { libraryID } = run;
    try {
        const libState = await run.store.libraries.get(libraryID);
        const since = libState?.itemVersion || 0;
        const listing = await run.backend.itemVersions(run.library, since);
        assertNotBehind(libState, listing.version);
        let count = (await keysToFetch(run, listing.versions)).length;
        if (since > 0 && listing.version > since) {
            const deleted =
                run.backend.deleted === undefined
                    ? await itemsMissingFrom(run)
                    : (await run.backend.deleted(run.library, since)).items;
            const rows = await run.store.items.bulkGet(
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
async function itemsMissingFrom(run: LibraryRun): Promise<string[]> {
    const all = await run.backend.itemVersions(run.library, 0);
    const missing: string[] = [];
    await run.store.items
        .where("[libraryID+key]")
        .between(...run.range)
        .each((r) => {
            if (!r.localOnly && r.version > 0 && !(r.key in all.versions))
                missing.push(r.key);
        });
    return missing;
}

/** Keys from a versions listing whose newer version this device lacks. */
async function keysToFetch(
    run: LibraryRun,
    versions: Record<string, number>,
): Promise<string[]> {
    const { libraryID } = run;
    const keys = Object.keys(versions);
    const ids = keys.map((k): [number, string] => [libraryID, k]);
    const [rows, logs, conflicts] = await Promise.all([
        run.store.items.bulkGet(ids),
        run.store.syncDeleteLog.bulkGet(ids),
        run.store.syncConflicts.bulkGet(ids),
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
async function fetchAndProcess(
    run: LibraryRun,
    keys: string[],
    v0: number,
): Promise<Set<string>> {
    const { signal } = run;
    const queued = new Set<string>();
    const now = run.nowISO();
    /** Children waiting for a parent, by the parent's key. */
    const waiting = new Map<string, AnyZoteroItem[]>();
    let done = 0;
    for (const slice of chunk(keys, FETCH_BULK_SIZE)) {
        if (signal?.aborted) throw new Error("Aborted");
        // CSL-JSON from the server, stored for the citation template filters.
        const res = await run.backend.items(
            run.library,
            slice,
            { csljson: true },
            signal,
        );
        if (res.version !== v0) throw new DownloadRestart();
        // Only what was asked for (see fetchServerCopies).
        const asked = new Set(slice);
        let batch = res.objects.filter((o) => asked.has(o.key));

        // Each round commits what it can; the children of what it
        // stored, waiting from earlier requests, go in the next round.
        while (batch.length > 0) {
            const stored = await processBatch(
                run,
                sortParentsFirst(batch),
                now,
                waiting,
            );
            batch = stored.flatMap((key) => {
                const children = waiting.get(key) ?? [];
                waiting.delete(key);
                return children;
            });
        }
        done += slice.length;
        run.onDownload?.(done, keys.length);
    }

    // Parents that never came: retry later.
    const orphans = [...waiting.values()].flat();
    if (orphans.length > 0) {
        const stored = new Set(
            await processBatch(run, sortParentsFirst(orphans), now, null),
        );
        for (const remote of orphans) {
            if (stored.has(remote.key)) continue;
            queued.add(remote.key);
            run.log(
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
async function processBatch(
    run: LibraryRun,
    objects: AnyZoteroItem[],
    now: string,
    waiting: Map<string, AnyZoteroItem[]> | null,
): Promise<string[]> {
    const { libraryID } = run;
    const outcomes = await run.write(async (tx) => {
        const out: string[] = [];
        for (const remote of objects) {
            const state = await tx.read(remote.key);
            const parent = remote.data.parentItem;
            const parentExists = !parent || !!(await tx.item(parent));
            const result = onRemoteObject(state, remote, {
                libraryID,
                parentExists,
                now,
            });
            out.push(result.outcome);
            const entry = await tx.queueEntry(remote.key);
            if (result.outcome === "queue") {
                if (waiting) continue;
                await tx.enqueue({
                    key: remote.key,
                    reason: "missing-parent",
                    tries: (entry?.tries ?? 0) + 1,
                    lastCheck: run.now(),
                });
                continue;
            }
            await tx.commit(remote.key, state, result.next);
            if (result.leftGroup)
                await tx.leaveGroup(result.leftGroup, remote.key);
            if (entry) await tx.dequeue(remote.key);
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
            run.changedItems.push({ libraryID, itemKey: remote.key });
    });
    return stored;
}

/**
 * Ends a complete download in one transaction: settles the open upload
 * journals, then moves the cursor; a full sync also clears the library's
 * need for one. A write still in the journal did not land: if it had,
 * the download would have returned its object (§4.5). Not so for
 * `queued` objects, which came but wait for their parent.
 */
async function finishDownload(
    run: LibraryRun,
    version: number,
    queued: ReadonlySet<string>,
    { fullSync = false } = {},
): Promise<void> {
    await run.write(async (tx) => {
        for (const { key } of await tx.journals()) {
            if (queued.has(key)) continue;
            const state = await tx.read(key);
            if (!state.journal) continue;
            const next = settleJournal(state);
            await tx.commit(key, state, next);
            const group = state.conflict?.group;
            if (group && !next.conflict) await tx.leaveGroup(group, key);
        }
        await tx.advanceItemVersion(version, { clearFullSync: fullSync });
    });
}

/**
 * Compares every object with the server: after an object-level 404/412,
 * or when local data exists without a cursor.
 */
export async function fullSync(run: LibraryRun): Promise<void> {
    const { libraryID } = run;
    for (let restart = 0; ; restart++) {
        try {
            await fullSyncOnce(run);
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
            await run.sleep(CONFLICT_DELAYS_S[restart]! * 1000, run.signal);
        }
    }
}

async function fullSyncOnce(run: LibraryRun) {
    const { libraryID, signal } = run;
    run.log("info", `Full sync of library ${libraryID}`);
    const listing = await run.backend.itemVersions(run.library, 0, signal);
    const versions = listing.versions;
    const v0 = listing.version;
    assertNotBehind(await run.store.libraries.get(libraryID), v0);

    const keys = await keysToFetch(run, versions);
    const queued = await fetchAndProcess(run, keys, v0);

    // Rows the server does not have: deleted remotely. On the Web, whose
    // deletion log may have expired, a row with unsynced changes and
    // nothing deleted above it is created again instead. A server with
    // no deletion record (Local) answers with its complete, current
    // listing: missing there is deleted there, and a changed row becomes
    // a conflict as on the Web (decision of 2026-12-06).
    // Streamed: only the few fields needed are kept, not every row.
    const missing: Pick<AnyIDBZoteroItem, "key" | "parentItem" | "synced">[] =
        [];
    await run.store.items
        .where("[libraryID+key]")
        .between(...run.range)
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
        const state = await readKey(run.store, libraryID, r.key);
        // Its deletion is known and waits on the user: a later listing
        // that still lacks it is no news (Local lists it every time).
        if (state.conflict?.kind === "remote-deleted") continue;
        const underMissing = r.parentItem && missingKeys.has(r.parentItem);
        if (
            run.backend.deleted !== undefined &&
            r.synced === 0 &&
            !state.conflict &&
            !underMissing
        )
            recreate.push(r.key);
        else removed.push(r.key);
    }
    if (recreate.length > 0) {
        // The candidates may have changed since they were found: each is
        // judged again on what it is now. One that no longer qualifies
        // is a deletion like the others, not skipped: the cursor moves
        // past it below, and no later sync would bring it up.
        const deletedAfterAll = await run.write(async (tx) => {
            const out: string[] = [];
            for (const key of recreate) {
                const state = await tx.read(key);
                const { row, conflict } = state;
                if (!row || conflict?.kind === "remote-deleted") continue;
                if (
                    row.synced === 0 &&
                    !conflict &&
                    !missingKeys.has(row.parentItem)
                )
                    await tx.commit(key, state, markForRecreation(state));
                else out.push(key);
            }
            return out;
        });
        removed.push(...deletedAfterAll);
    }
    await processDeletions(run, removed);

    // Pending deletes the server no longer has anything to apply to. A
    // server without a deletion record still shows them by their absence.
    const deletedRemotely = new Set<string>();
    if (run.backend.deleted !== undefined) {
        const deletions = await run.backend.deleted(run.library, 0, signal);
        if (deletions.version !== v0) throw new DownloadRestart();
        for (const key of deletions.items) deletedRemotely.add(key);
    }
    const logs = await run.store.syncDeleteLog
        .where("[libraryID+key]")
        .between(...run.range)
        .toArray();
    const settled = logs.filter(
        (l) => deletedRemotely.has(l.key) || !(l.key in versions),
    );
    if (settled.length > 0) {
        await run.write(async (tx) => {
            for (const l of settled) {
                const state = await tx.read(l.key);
                if (!state.row) await tx.commit(l.key, state, {});
            }
        });
    }

    // Children that waited for their parent and are gone themselves.
    const orphans = (await queuedOrphans(run)).filter(
        (e) => !(e.key in versions),
    );
    if (orphans.length > 0) {
        await run.write(async (tx) => {
            for (const { key } of orphans) {
                const entry = await tx.queueEntry(key);
                if (entry?.reason === "missing-parent") await tx.dequeue(key);
            }
        });
    }

    await finishDownload(run, v0, queued, { fullSync: true });
}
