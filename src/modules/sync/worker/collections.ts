/** Downloading one library's collections: pull-only, the server's copy wins. */
import { normalizeCollection } from "modules/store/core/normalize";
import {
    deleteCollections,
    putCollections,
    setCollectionVersion,
} from "modules/store/worker";
import {
    assertNotBehind,
    chunk,
    FETCH_BULK_SIZE,
    inContext,
} from "modules/sync/worker/library-run";
import { ZotFlowErrorCode } from "common/error";

import type { LibraryRun } from "modules/sync/worker/library-run";

export async function pullCollections(run: LibraryRun): Promise<void> {
    const { libraryID } = run;
    try {
        const libState = await run.store.libraries.get(libraryID);
        const localVersion = libState?.collectionVersion || 0;

        run.log("debug", `Pulling collections from v${localVersion}...`);

        const listing = await run.backend.collectionVersions(
            run.library,
            localVersion,
            run.signal,
        );
        const serverHeaderVersion = listing.version;
        assertNotBehind(libState, serverHeaderVersion);

        if (serverHeaderVersion <= localVersion) {
            run.log("debug", "Collections are up to date.");
            return;
        }

        for (const slice of chunk(
            Object.keys(listing.versions),
            FETCH_BULK_SIZE,
        )) {
            const { objects: newCollections } = await run.backend.collections(
                run.library,
                slice,
                run.signal,
            );
            // Collections are pull-only: the server copy always wins.
            await putCollections(
                run.store,
                newCollections.map((c) => normalizeCollection(c, libraryID)),
            );
            if (newCollections.length > 0) run.touched = true;
        }

        if (localVersion > 0) {
            const deletedKeys =
                run.backend.deleted === undefined
                    ? // No record of deletions: whatever the complete
                      // listing lacks is gone.
                      await collectionsMissingFrom(run)
                    : (
                          await run.backend.deleted(
                              run.library,
                              localVersion,
                              run.signal,
                          )
                      ).collections;
            const removed = await deleteCollections(
                run.store,
                libraryID,
                deletedKeys,
            );
            if (removed > 0) run.touched = true;
        }

        await setCollectionVersion(run.store, libraryID, serverHeaderVersion);
    } catch (e) {
        throw inContext(
            e,
            ZotFlowErrorCode.NETWORK_ERROR,
            "Pull Collections failed",
        );
    }
}

/** Stored collections a complete listing of the server does not have. */
async function collectionsMissingFrom(run: LibraryRun): Promise<string[]> {
    const all = await run.backend.collectionVersions(
        run.library,
        0,
        run.signal,
    );
    const stored = await run.store.collections
        .where("[libraryID+key]")
        .between(...run.range)
        .primaryKeys();
    return stored.map(([, key]) => key).filter((key) => !(key in all.versions));
}
