/**
 * Uploading one library (§4.6 of docs/sync-architecture.md): rows in
 * batches, then deletes, each write in the journal until its answer is
 * stored.
 */
import { backendStatus, writeRefused } from "modules/backend/worker";
import {
    afterWrite,
    beforeSend,
    fromServer,
    markForRecreation,
    withoutCollections,
} from "modules/store/core/decide";
import { pullCollections } from "modules/sync/worker/collections";
import { chunk } from "modules/sync/worker/library-run";
import { fetchServerCopies } from "modules/sync/worker/server-copies";
import {
    pendingDeletes,
    uploadCandidates,
} from "modules/sync/worker/upload-candidates";
import { errorMessage, ZotFlowError, ZotFlowErrorCode } from "common/error";

import type { Backend } from "modules/backend/worker";
import type {
    FollowUp,
    WriteObject,
    WriteResult,
} from "modules/store/core/decide";
import type { ItemDataJSON } from "modules/store/core/schema";
import type { LibraryTx } from "modules/store/worker";
import type { LibraryRun } from "modules/sync/worker/library-run";
import type { AnyZoteroItem } from "common/zotero/api";

/** Objects per write request (API limit). */
const WRITE_BULK_SIZE = 50;
/** Keys per batch DELETE. */
const DELETE_BULK_SIZE = 50;
/** Rows refused alone with a 400, nothing accepted, before the library counts as refusing writes. */
const MAX_MALFORMED = 3;

/**
 * How an upload pass ended (§4.1). `refused`: the server takes no write to
 * this library now; what waits stays, and nothing was sent after.
 */
export type UploadOutcome =
    | "success"
    | "nothing"
    | "library-conflict"
    | "object-conflict"
    | "restart"
    | "refused";

/** Answers that refuse a write request as a whole, whatever is retried. */
function refusesRequest(error: unknown): boolean {
    return (
        writeRefused(error) && [400, 403, 413].includes(backendStatus(error))
    );
}

/**
 * Uploads unsynced rows, then pending deletes, along one precondition
 * chain. A request refused as too large or malformed is halved until
 * the row at fault is alone; the rest still goes.
 */
export async function upload(run: LibraryRun): Promise<UploadOutcome> {
    const { libraryID, signal } = run;
    if (!run.backend.capabilities.write) {
        throw new ZotFlowError(
            ZotFlowErrorCode.CONFIG_MISSING,
            "SyncEngine",
            "This connection cannot upload changes.",
        );
    }
    const candidates = await uploadCandidates(run);
    const deletes = await pendingDeletes(run);
    if (candidates.length === 0 && deletes.length === 0) return "nothing";

    run.log(
        "debug",
        `Pushing changes: ${deletes.length} deletions, ${candidates.length} upserts.`,
    );

    let version = (await run.store.libraries.get(libraryID))?.itemVersion || 0;
    let fullSyncNeeded = false;
    let restart = false;

    const batches = chunk(
        candidates.map((r) => r.key),
        WRITE_BULK_SIZE,
    );
    /** Whether the server took any request of this pass. */
    let accepted = false;
    /** Rows refused alone with a 400, and the answer to each. */
    const malformed: { key: string; error: string }[] = [];
    for (;;) {
        const batch = batches.shift();
        if (batch === undefined) break;
        if (signal?.aborted) throw new Error("Aborted");

        const sent = await prepareWrites(run, batch);
        if (sent.length === 0) continue;

        let written;
        try {
            written = await run.backend.writeItems(
                run.library,
                sent.map((s) => s.payload),
                version,
                signal,
            );
        } catch (e) {
            // A refused request changed nothing. Otherwise the write may
            // have landed, and the journal keeps the question for the
            // next download.
            if (writeRefused(e))
                await dropJournals(
                    run,
                    sent.map((s) => s.key),
                );
            if (backendStatus(e) === 412) {
                run.log(
                    "warn",
                    "Library modified during push (412). Retry needed.",
                );
                return "library-conflict";
            }
            if (!refusesRequest(e)) throw e;
            const status = backendStatus(e);
            if (status === 403) {
                run.refusal = errorMessage(e);
                return "refused";
            }
            if (sent.length > 1) {
                // In order, so parents still go before their children.
                const keys = sent.map((s) => s.key);
                batches.unshift(...chunk(keys, Math.ceil(keys.length / 2)));
                continue;
            }
            const refused = { key: sent[0]!.key, error: errorMessage(e) };
            if (status === 413) {
                await refuse(run, refused.key, refused.error);
                await fetchServerCopies(run, [refused.key]);
                continue;
            }
            // Zotero answers a bad object on its own, not with a 400 for
            // the request: until something is accepted, the fault may be
            // in the request, not in the row.
            malformed.push(refused);
            if (!accepted && malformed.length >= MAX_MALFORMED) break;
            continue;
        }

        accepted = true;
        version = written.version;
        const unfinished = await storeResults(run, sent, written);
        const next = await handleFollowUps(run, unfinished);
        if (next.fullSyncNeeded) fullSyncNeeded = true;
        if (next.restart) restart = true;
    }

    if (malformed.length > 0) {
        if (!accepted) {
            run.refusal = malformed[0]!.error;
            return "refused";
        }
        for (const { key, error } of malformed) await refuse(run, key, error);
        await fetchServerCopies(
            run,
            malformed.map((m) => m.key),
        );
    }

    if (fullSyncNeeded) {
        await run.write((tx) => tx.requireFullSync());
        return "object-conflict";
    }
    if (restart) return "restart";

    return uploadDeletes(run, version);
}

/** One row of a write request. */
interface SentWrite {
    key: string;
    payload: WriteObject;
    revision: number;
    data: ItemDataJSON;
}

/**
 * The writes for `keys`, each in the journal before it is sent. Built from
 * the rows as they are now, not as they were listed.
 */
async function prepareWrites(
    run: LibraryRun,
    keys: string[],
): Promise<SentWrite[]> {
    const now = run.nowISO();
    return run.write(async (tx) => {
        const out: SentWrite[] = [];
        for (const key of keys) {
            const state = await tx.read(key);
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
                const parent = await tx.item(row.parentItem);
                if (
                    parent?.version === 0 &&
                    !out.some((o) => o.key === parent.key)
                )
                    continue;
            }
            const { next, payload } = beforeSend(state, key, now);
            await tx.commit(key, state, next);
            out.push({
                key,
                payload,
                revision: next.journal!.revision,
                data: next.journal!.sent,
            });
        }
        return out;
    });
}

/** A write whose answer leaves something to do. */
interface Unfinished {
    key: string;
    followUp: FollowUp;
    error: string;
}

/**
 * Stores the server's answer to each write and moves the cursor, in one
 * transaction.
 *
 * @returns the writes that need a follow-up.
 */
async function storeResults(
    run: LibraryRun,
    sent: SentWrite[],
    { version, response }: Awaited<ReturnType<Backend["writeItems"]>>,
): Promise<Unfinished[]> {
    const unfinished: Unfinished[] = [];
    const doneAt = run.nowISO();
    await run.write(async (tx) => {
        for (let i = 0; i < sent.length; i++) {
            const { key, revision, data } = sent[i]!;
            const slot = String(i);
            let result: WriteResult;
            const echo = response.successful?.[slot];
            if (echo) result = { type: "success", echo };
            else if (response.unchanged?.[slot] !== undefined)
                result = { type: "unchanged" };
            else {
                const f = response.failed?.[slot];
                result = {
                    type: "failed",
                    code: f?.code ?? 500,
                    message: f?.message ?? "No result",
                };
            }

            if (result.type === "success" && result.echo.key !== key) {
                await adoptServerKey(tx, key, result.echo);
                await tx.dequeue(key);
                continue;
            }
            const state = await tx.read(key);
            const { next, followUp } = afterWrite(
                state,
                { revision, data },
                result,
                run.libraryID,
                doneAt,
            );
            await tx.commit(key, state, next);
            if (result.type === "failed") {
                run.log("warn", `Item failed ${key}:`, { error: result });
            } else {
                // Written: an earlier failure's retry entry is done.
                await tx.dequeue(key);
            }
            if (followUp !== "none")
                unfinished.push({
                    key,
                    followUp,
                    error:
                        result.type === "failed"
                            ? `${result.code}: ${result.message}`
                            : "",
                });
        }
        await tx.advanceItemVersion(version);
    });
    return unfinished;
}

/**
 * Does what the answers to a request ask for.
 *
 * @returns whether the library needs a full sync, and whether a row was
 *   changed so that another upload round can succeed.
 */
async function handleFollowUps(
    run: LibraryRun,
    unfinished: Unfinished[],
): Promise<{ fullSyncNeeded: boolean; restart: boolean }> {
    let fullSyncNeeded = false;
    let restart = false;
    const refused: string[] = [];
    if (unfinished.some((u) => u.followUp === "missing-collection")) {
        // One may have gone after this sync read the collections.
        await pullCollections(run);
    }
    for (const { key, followUp, error } of unfinished) {
        switch (followUp) {
            case "full-sync":
                fullSyncNeeded = true;
                break;
            case "missing-parent":
                if (await recreateMissingParent(run, key, error))
                    restart = true;
                break;
            case "missing-collection":
                if (
                    !run.collectionsDropped.has(key) &&
                    (await dropMissingCollections(run, key))
                ) {
                    run.collectionsDropped.add(key);
                    restart = true;
                } else {
                    await refuse(run, key, error);
                    refused.push(key);
                }
                break;
            case "refused":
                refused.push(key);
                break;
            case "retry-later":
                await run.write(async (tx) => {
                    const entry = await tx.queueEntry(key);
                    await tx.enqueue({
                        key,
                        reason: "server-error",
                        tries: (entry?.tries ?? 0) + 1,
                        lastCheck: run.now(),
                    });
                });
                break;
        }
    }
    if (refused.length > 0) await fetchServerCopies(run, refused);
    return { fullSyncNeeded, restart };
}

/** Uploads the pending deletes, the last part of an upload pass. */
async function uploadDeletes(
    run: LibraryRun,
    since: number,
): Promise<UploadOutcome> {
    const { signal } = run;
    let version = since;
    // Re-read now: some may have been resolved meanwhile.
    for (const batch of chunk(await pendingDeletes(run), DELETE_BULK_SIZE)) {
        if (signal?.aborted) throw new Error("Aborted");
        let deleted;
        try {
            deleted = await run.backend.deleteItems(
                run.library,
                batch,
                version,
                signal,
            );
        } catch (e) {
            if (backendStatus(e) === 412) {
                run.log(
                    "warn",
                    "Library modified during delete (412). Retry needed.",
                );
                return "library-conflict";
            }
            if (refusesRequest(e)) {
                run.refusal = errorMessage(e);
                return "refused";
            }
            throw e;
        }
        version = deleted.version;
        await run.write(async (tx) => {
            for (const key of batch) {
                const state = await tx.read(key);
                if (state.row || state.conflict) continue;
                await tx.commit(key, state, {});
                run.log("debug", `Successfully deleted: ${key}`);
            }
            await tx.advanceItemVersion(version);
        });
    }
    return "success";
}

/**
 * Lists a row the server would not take as a conflict, with its answer:
 * the upload passes it over until the user decides.
 */
async function refuse(run: LibraryRun, key: string, error: string) {
    const { libraryID } = run;
    await run.write(async (tx) => {
        const state = await tx.read(key);
        if (!state.row || state.row.synced === 1 || state.conflict) return;
        await tx.commit(key, state, {
            ...state,
            conflict: {
                libraryID,
                key,
                kind: "refused",
                remoteVersion: 0,
                fields: [],
                error,
                createdAt: run.nowISO(),
            },
        });
    });
}

/**
 * Takes a row out of the collections this device no longer has, after
 * the server refused it for one. Not done before a refusal: a collection
 * missing here may still exist there.
 *
 * @returns whether there were any.
 */
async function dropMissingCollections(
    run: LibraryRun,
    key: string,
): Promise<boolean> {
    const { libraryID } = run;
    const row = await run.store.items.get([libraryID, key]);
    const listed = row?.collections ?? [];
    const stored = await run.store.collections.bulkGet(
        listed.map((c): [number, string] => [libraryID, c]),
    );
    const gone = new Set(listed.filter((_, i) => !stored[i]));
    if (gone.size === 0) return false;
    run.log(
        "warn",
        `${key} was in collections deleted in Zotero (${[...gone].join(", ")}); uploading it without them.`,
    );
    return run.write(async (tx) => {
        const state = await tx.read(key);
        if (!state.row || state.conflict) return false;
        await tx.commit(key, state, withoutCollections(state, gone));
        return true;
    });
}

/** Clears the journal of writes known not to have been applied. */
async function dropJournals(run: LibraryRun, keys: string[]) {
    await run.write(async (tx) => {
        for (const key of keys) {
            const state = await tx.read(key);
            if (state.journal)
                await tx.commit(key, state, {
                    ...state,
                    journal: undefined,
                });
        }
    });
}

/** The server stored a create under another key: move the row there. */
async function adoptServerKey(tx: LibraryTx, key: string, echo: AnyZoteroItem) {
    const state = await tx.read(key);
    await tx.commit(key, state, {});
    const target = await tx.read(echo.key);
    await tx.commit(echo.key, target, {
        row: fromServer(echo, tx.libraryID, state.row),
    });
}

/**
 * A write failed because the server lacks the parent. If the parent is
 * here and clean, it was deleted remotely without this device seeing it:
 * create it again (§4.6).
 */
async function recreateMissingParent(
    run: LibraryRun,
    key: string,
    error: string,
): Promise<boolean> {
    const { libraryID } = run;
    const child = await run.store.items.get([libraryID, key]);
    if (child && !child.parentItem) {
        // No parent to recreate: the answer is about the row itself.
        await refuse(run, key, error);
        return false;
    }
    return run.write(async (tx) => {
        const row = await tx.item(key);
        if (!row?.parentItem) return false;
        const state = await tx.read(row.parentItem);
        if (!state.row && !state.deleteLog) {
            // The parent exists nowhere (1.6.6 dropped only its row when
            // it accepted a remote deletion): nothing to recreate it
            // from. Without a conflict the write would be refused again
            // on every upload round.
            const child = await tx.read(key);
            if (child.conflict) return false;
            await tx.commit(key, child, {
                ...child,
                conflict: {
                    libraryID,
                    key,
                    kind: "refused",
                    remoteVersion: 0,
                    fields: [],
                    error: "Its parent item no longer exists in Zotero.",
                    orphan: true,
                    createdAt: run.nowISO(),
                },
            });
            run.log(
                "warn",
                `Parent ${row.parentItem} of ${key} exists nowhere; listed as a conflict.`,
            );
            return false;
        }
        if (!state.row || state.row.synced === 0 || state.conflict)
            return false;
        await tx.commit(row.parentItem, state, markForRecreation(state));
        run.log(
            "warn",
            `Parent ${row.parentItem} of ${key} is missing on the server; recreating it.`,
        );
        return true;
    });
}
