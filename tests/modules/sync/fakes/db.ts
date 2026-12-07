/**
 * The sync suites' store, as one module-level binding.
 *
 * The sync tests were written against 1.x's `db` singleton. The store is
 * now opened by its caller (store decision 8); here `resetDb()` opens a
 * fresh one and `db`, a live binding, follows it, so a test body reads
 * `db.items…` as before. The harness calls `resetDb()`; the seed helpers
 * write into the current store.
 */
import {
    createTestStore,
    seedCollection as seedCollectionIn,
    seedItem as seedItemIn,
    seedKey as seedKeyIn,
    seedLibrary as seedLibraryIn,
} from "../../store/test-store";

import type { ZotFlowDB } from "modules/store/worker";
import type { ShownConflict } from "modules/sync/protocol/conflicts";

export let db: ZotFlowDB;

/**
 * Delete the current store and open a fresh, empty one. Deleted, not just
 * closed: fake-indexeddb keeps every database, and in it every finished
 * transaction, which runs a wide model search out of memory.
 */
export async function resetDb(): Promise<ZotFlowDB> {
    await db?.delete();
    db = await createTestStore();
    return db;
}

type Rest<F> = F extends (store: ZotFlowDB, ...rest: infer R) => infer T
    ? (...rest: R) => T
    : never;

export const seedLibrary: Rest<typeof seedLibraryIn> = (...a) =>
    seedLibraryIn(db, ...a);
export const seedKey: Rest<typeof seedKeyIn> = (...a) => seedKeyIn(db, ...a);
export const seedItem: Rest<typeof seedItemIn> = (...a) => seedItemIn(db, ...a);
export const seedCollection: Rest<typeof seedCollectionIn> = (...a) =>
    seedCollectionIn(db, ...a);

/** The conflict of `key` as a list read now shows it (none: as if one just ended). */
export async function shownConflict(
    libraryID: number,
    key: string,
): Promise<ShownConflict> {
    const c = await db.syncConflicts.get([libraryID, key]);
    return { libraryID, key, kind: c?.kind ?? "changed", group: c?.group };
}

/**
 * Run `change` once, right before a write transaction opens: the next one,
 * or the one after `skip` others. What the code under test read before that
 * transaction is then out of date. Returns whether it ran.
 */
export function beforeWrite(
    change: () => Promise<unknown>,
    skip = 0,
): () => boolean {
    const store = db;
    const open = store.transaction.bind(store) as (
        ...args: unknown[]
    ) => Promise<unknown>;
    let ran = false;
    (store as { transaction: unknown }).transaction = async (
        ...args: unknown[]
    ) => {
        if (!ran && args[0] === "rw" && skip-- === 0) {
            ran = true;
            await change();
        }
        return open(...args);
    };
    return () => ran;
}
