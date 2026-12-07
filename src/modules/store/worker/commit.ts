/**
 * The one place that writes sync state, through `transact`.
 *
 * The caller decides which writes belong together; `transact` fixes the
 * tables they span and hands the caller a `LibraryTx`, bound to that
 * transaction and one library. `LibraryTx.commit` takes the state a decision
 * produced (`decide.ts`) and writes it: the row with its derived columns
 * (index fields from `raw.data`, `syncStatus` from `synced` / `version` /
 * `localOnly` / the conflict), copies of every snapshot, and the merge base,
 * delete log, journal and conflict records.
 *
 * Inside a transaction, await nothing but the `LibraryTx`: IndexedDB commits
 * one that waits for anything else (a request, a file).
 */
import Dexie from "dexie";

import { deriveIndexFields } from "modules/store/core/normalize";
import { deriveSyncStatus, treeFingerprint } from "modules/store/core/model";
import { ZotFlowError, ZotFlowErrorCode } from "common/error";

import type { KeyState } from "modules/store/core/model";
import type { ZotFlowDB } from "modules/store/worker/db";
import type { Table, Transaction } from "dexie";
import type {
    AnyIDBZoteroItem,
    IDBSyncConflict,
    IDBSyncGroup,
    IDBSyncQueueEntry,
    IDBUploadJournal,
} from "modules/store/core/schema";

/** The tables a sync transaction spans. */
const SYNC_TABLES = [
    "items",
    "syncCache",
    "syncDeleteLog",
    "syncConflicts",
    "syncGroups",
    "syncQueue",
    "uploadJournal",
    "libraries",
] as const;

type SyncTables = Pick<ZotFlowDB, (typeof SYNC_TABLES)[number]>;

/**
 * The same tables bound to `trans`. A table taken from the database runs in
 * whatever transaction is current, and in a new one of its own when there is
 * none; a bound table fails once its transaction is over.
 */
function boundTables(trans: Transaction): SyncTables {
    return Object.fromEntries(
        SYNC_TABLES.map((name) => [name, trans.table(name)]),
    ) as unknown as SyncTables;
}

/**
 * Reads everything sync records about one object. Outside a transaction,
 * for listings and for finding candidates; what a write depends on is read
 * with `LibraryTx.read`.
 */
export async function readKey(
    tables: SyncTables,
    libraryID: number,
    key: string,
): Promise<KeyState> {
    const id: [number, string] = [libraryID, key];
    const [row, cache, deleteLog, journal, conflict] = await Promise.all([
        tables.items.get(id),
        tables.syncCache.get(id),
        tables.syncDeleteLog.get(id),
        tables.uploadJournal.get(id),
        tables.syncConflicts.get(id),
    ]);
    return { row, cache, deleteLog, journal, conflict };
}

/** A row as it is stored: derived columns recomputed, legacy fields gone. */
function finalizeRow(
    row: AnyIDBZoteroItem,
    conflict: IDBSyncConflict | undefined,
): AnyIDBZoteroItem {
    const out = structuredClone(row) as AnyIDBZoteroItem & {
        syncError?: unknown;
        serverCopyRaw?: unknown;
    };
    delete out.syncError;
    delete out.serverCopyRaw;
    Object.assign(out, deriveIndexFields(out.raw.data));
    // The row's version is the server version its data is based on; the
    // payload's copies follow it so nothing reads a stale one.
    out.raw.version = out.version;
    (out.raw.data as { version?: number }).version = out.version;
    if (out.raw.data.dateAdded) out.dateAdded = out.raw.data.dateAdded;
    if (out.raw.data.dateModified) out.dateModified = out.raw.data.dateModified;
    out.syncStatus = deriveSyncStatus(out, conflict);
    return out;
}

/**
 * Writes `next` for one key, replacing what `prev` (as read in the same
 * transaction) recorded. Parts that are the same object in both are left
 * alone; everything written is a copy.
 */
async function writeKey(
    tables: SyncTables,
    libraryID: number,
    key: string,
    prev: KeyState,
    next: KeyState,
): Promise<void> {
    const id: [number, string] = [libraryID, key];
    const put = async <T>(
        table: Table<T, [number, string]>,
        before: T | undefined,
        after: T | undefined,
    ) => {
        if (before === after) return;
        if (after === undefined) await table.delete(id);
        else await table.put(structuredClone(after));
    };
    await put(tables.syncCache, prev.cache, next.cache);
    await put(tables.syncDeleteLog, prev.deleteLog, next.deleteLog);
    await put(tables.uploadJournal, prev.journal, next.journal);
    await put(tables.syncConflicts, prev.conflict, next.conflict);
    // The row's status depends on the conflict, so it is rewritten whenever
    // either changed.
    if (prev.row !== next.row || prev.conflict !== next.conflict) {
        if (next.row)
            await tables.items.put(finalizeRow(next.row, next.conflict));
        else if (prev.row) await tables.items.delete(id);
    }
}

/** The rows directly under any of `keys` (a prefix of the compound parent index). */
async function childrenOf(
    tables: SyncTables,
    libraryID: number,
    keys: readonly string[],
): Promise<AnyIDBZoteroItem[]> {
    return tables.items
        .where("[libraryID+parentItem]")
        .anyOf(keys.map((k): [number, string] => [libraryID, k]))
        .toArray();
}

/** Every local descendant of `key` (children, their children, …). */
async function getDescendants(
    tables: SyncTables,
    libraryID: number,
    key: string,
): Promise<AnyIDBZoteroItem[]> {
    const out: AnyIDBZoteroItem[] = [];
    const seen = new Set([key]);
    let frontier = [key];
    while (frontier.length > 0) {
        // One query per level.
        const children = await childrenOf(tables, libraryID, frontier);
        const next: string[] = [];
        for (const c of children) {
            if (seen.has(c.key)) continue;
            seen.add(c.key);
            out.push(c);
            next.push(c.key);
        }
        frontier = next;
    }
    return out;
}

/**
 * The subtree fingerprint of a top-level item (see `treeFingerprint`), or
 * undefined for a child or a missing item. Computed when a source note is
 * checked or rendered, never stored: nothing on the write paths keeps it.
 */
export async function itemTreeFingerprint(
    db: ZotFlowDB,
    libraryID: number,
    key: string,
): Promise<string | undefined> {
    const top = await db.items.get([libraryID, key]);
    if (!top || top.parentItem) return undefined;
    return treeFingerprint([
        top,
        ...(await getDescendants(db, libraryID, key)),
    ]);
}

function misuse(message: string): ZotFlowError {
    return new ZotFlowError(
        ZotFlowErrorCode.DB_WRITE_FAILED,
        "transact",
        message,
    );
}

/**
 * One library's sync state inside one transaction (see `transact`). It
 * writes to that library only, and every method fails once the transaction
 * is over.
 */
export class LibraryTx {
    private readonly tables: SyncTables;
    /** The state last read of each key and not committed over since. */
    private readonly current = new Map<string, KeyState>();
    private visible = false;

    constructor(
        private readonly trans: Transaction,
        readonly libraryID: number,
    ) {
        this.tables = boundTables(trans);
    }

    /**
     * Whether a commit wrote what views show: an item, a pending delete or a
     * conflict, not bookkeeping alone. True of the store only once the
     * transaction resolved.
     */
    get changed(): boolean {
        return this.visible;
    }

    /* ----------------------------- Objects ---------------------------- */

    /** Everything sync records about `key`. */
    async read(key: string): Promise<KeyState> {
        const state = await readKey(this.tables, this.libraryID, key);
        this.current.set(key, state);
        return state;
    }

    /**
     * Writes `next` over `prev` for `key`. `prev` is what the last `read` of
     * `key` in this transaction returned: only the parts that differ from it
     * are written, so an older one would leave changes out. Read again
     * before committing the same key again.
     */
    async commit(key: string, prev: KeyState, next: KeyState): Promise<void> {
        this.assertActive();
        if (this.current.get(key) !== prev)
            throw misuse(
                `${key} was not read in this transaction since its last commit`,
            );
        for (const record of [
            next.row,
            next.cache,
            next.deleteLog,
            next.journal,
            next.conflict,
        ]) {
            if (
                record &&
                (record.libraryID !== this.libraryID || record.key !== key)
            )
                throw misuse(
                    `A record of ${record.libraryID}/${record.key} cannot be stored as ${this.libraryID}/${key}`,
                );
        }
        this.current.delete(key);
        await writeKey(this.tables, this.libraryID, key, prev, next);
        if (
            prev.row !== next.row ||
            prev.deleteLog !== next.deleteLog ||
            prev.conflict !== next.conflict
        )
            this.visible = true;
    }

    /** Reads the current state of `key`, applies `decide`, commits the result. */
    async update(
        key: string,
        decide: (state: KeyState) => KeyState,
    ): Promise<KeyState> {
        const prev = await this.read(key);
        const next = decide(prev);
        await this.commit(key, prev, next);
        return next;
    }

    /** The row of `key` alone. */
    async item(key: string): Promise<AnyIDBZoteroItem | undefined> {
        return this.tables.items.get([this.libraryID, key]);
    }

    /** The rows directly under any of `keys`. */
    async children(keys: readonly string[]): Promise<AnyIDBZoteroItem[]> {
        return childrenOf(this.tables, this.libraryID, keys);
    }

    /** Every row under `key`, level by level. */
    async descendants(key: string): Promise<AnyIDBZoteroItem[]> {
        return getDescendants(this.tables, this.libraryID, key);
    }

    /** The conflict of `key` alone. */
    async conflict(key: string): Promise<IDBSyncConflict | undefined> {
        return this.tables.syncConflicts.get([this.libraryID, key]);
    }

    /** The library's writes whose outcome is unknown. */
    async journals(): Promise<IDBUploadJournal[]> {
        return this.tables.uploadJournal
            .where("[libraryID+key]")
            .between(
                [this.libraryID, Dexie.minKey],
                [this.libraryID, Dexie.maxKey],
            )
            .toArray();
    }

    /* ------------------------- Conflict groups ------------------------ */

    async group(id: string): Promise<IDBSyncGroup | undefined> {
        return this.tables.syncGroups.get([this.libraryID, id]);
    }

    /** The conflicts that name `id` as their group. */
    async groupConflicts(id: string): Promise<IDBSyncConflict[]> {
        return this.tables.syncConflicts
            .where("[libraryID+group]")
            .equals([this.libraryID, id])
            .toArray();
    }

    /** Stores a group; one without members goes. */
    async putGroup(group: Omit<IDBSyncGroup, "libraryID">): Promise<void> {
        this.assertActive();
        if (group.members.length === 0)
            await this.tables.syncGroups.delete([this.libraryID, group.id]);
        else
            await this.tables.syncGroups.put(
                structuredClone({ ...group, libraryID: this.libraryID }),
            );
    }

    /** Takes `key` out of group `id`; an emptied group goes. */
    async leaveGroup(id: string, key: string): Promise<void> {
        this.assertActive();
        const record = await this.group(id);
        if (record)
            await this.putGroup({
                ...record,
                members: record.members.filter((m) => m !== key),
            });
    }

    /* --------------------------- Retry queue -------------------------- */

    async queueEntry(key: string): Promise<IDBSyncQueueEntry | undefined> {
        return this.tables.syncQueue.get([this.libraryID, key]);
    }

    async enqueue(entry: Omit<IDBSyncQueueEntry, "libraryID">): Promise<void> {
        this.assertActive();
        await this.tables.syncQueue.put({
            ...entry,
            libraryID: this.libraryID,
        });
    }

    async dequeue(key: string): Promise<void> {
        this.assertActive();
        await this.tables.syncQueue.delete([this.libraryID, key]);
    }

    /* ----------------------------- Library ---------------------------- */

    /**
     * Moves the library's item cursor, in the transaction that stores what
     * it covers. `clearFullSync`: a full sync reached it, so the library no
     * longer needs one (the same row update).
     */
    async advanceItemVersion(
        version: number,
        options: { clearFullSync?: boolean } = {},
    ): Promise<void> {
        this.assertActive();
        await this.tables.libraries.update(
            this.libraryID,
            options.clearFullSync
                ? { itemVersion: version, needsFullSync: false }
                : { itemVersion: version },
        );
    }

    /** The next sync compares every object with the server. */
    async requireFullSync(): Promise<void> {
        this.assertActive();
        await this.tables.libraries.update(this.libraryID, {
            needsFullSync: true,
        });
    }

    /** Also for a write that would touch no table, and so not fail by itself. */
    private assertActive(): void {
        if (!this.trans.active) throw misuse("The transaction is over");
    }
}

/**
 * Runs `run` in one read-write transaction over the sync tables: everything
 * it writes is stored, or nothing. Resolves once it is stored.
 *
 * Not inside another transaction: the inner one would resolve before the
 * outer commits, and its caller could announce writes that the outer one
 * then takes back.
 */
export async function transact<T>(
    db: ZotFlowDB,
    libraryID: number,
    run: (tx: LibraryTx) => Promise<T>,
): Promise<T> {
    if (Dexie.currentTransaction)
        throw misuse("A transaction cannot start inside another");
    return db.transaction(
        "rw",
        SYNC_TABLES.map((name) => db.table(name)),
        (trans) => run(new LibraryTx(trans, libraryID)),
    );
}
