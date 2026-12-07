/** The server's copies of refused writes, which Accept Remote needs. */
import { chunk, FETCH_BULK_SIZE } from "modules/sync/worker/library-run";

import type { ItemDataJSON } from "modules/store/core/schema";
import type { LibraryRun } from "modules/sync/worker/library-run";
import type { AnyZoteroItem } from "common/zotero/api";

/**
 * Stores the server's copies on refused writes' conflicts, for Accept
 * Remote. Best-effort: a copy that cannot be fetched now is fetched by
 * a later sync (see `fetchMissingServerCopies`).
 */
export async function fetchServerCopies(run: LibraryRun, keys: string[]) {
    for (const slice of chunk(keys, FETCH_BULK_SIZE)) {
        let remotes: AnyZoteroItem[];
        try {
            const res = await run.backend.items(
                run.library,
                slice,
                { csljson: false },
                run.signal,
            );
            // Only objects with a requested key: the server ignores an
            // `itemKey` filter it cannot parse (an invalid key) and
            // answers with other items (measured on api.zotero.org).
            const asked = new Set(slice);
            remotes = res.objects.filter((o) => asked.has(o.key));
        } catch (e) {
            if (run.signal?.aborted) throw e;
            run.log(
                "warn",
                `Could not fetch the server copy of ${slice.join(", ")}`,
                { error: e },
            );
            continue;
        }
        if (remotes.length === 0) continue;
        await run.write(async (tx) => {
            for (const remote of remotes) {
                const state = await tx.read(remote.key);
                if (state.conflict?.kind !== "refused") continue;
                await tx.commit(remote.key, state, {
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
export async function fetchMissingServerCopies(run: LibraryRun) {
    const { libraryID } = run;
    const conflicts = await run.store.syncConflicts
        .where("[libraryID+key]")
        .between(...run.range)
        .toArray();
    const refused = conflicts.filter(
        (c) => c.kind === "refused" && !c.remote && !c.orphan,
    );
    if (refused.length === 0) return;
    const rows = await run.store.items.bulkGet(
        refused.map((c): [number, string] => [libraryID, c.key]),
    );
    // A create the server never had has no copy to fetch.
    const keys = refused
        .filter((_, i) => (rows[i]?.version ?? 0) > 0)
        .map((c) => c.key);
    if (keys.length > 0) await fetchServerCopies(run, keys);
}
