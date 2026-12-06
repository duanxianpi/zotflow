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
