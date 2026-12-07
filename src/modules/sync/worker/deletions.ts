/** Applying what was deleted in Zotero to one library's stored items. */
import {
    hasPendingChanges,
    isLocalRecreation,
    joinGroup,
} from "modules/store/core/decide";

import type { KeyState } from "modules/store/core/model";
import type { AnyIDBZoteroItem } from "modules/store/core/schema";
import type { LibraryRun } from "modules/sync/worker/library-run";

/**
 * Applies remote deletions (§4.4). A deleted subtree with nothing
 * pending goes; one holding local changes becomes one conflict group
 * (§5.4) whose members are the changed rows and their ancestors.
 */
export async function processDeletions(run: LibraryRun, keys: string[]) {
    const { libraryID } = run;
    if (keys.length === 0) return;
    const deleted = new Set(keys);
    const removedRows: AnyIDBZoteroItem[] = [];

    // Keys with no row: only bookkeeping is left.
    await run.write(async (tx) => {
        for (const key of keys) {
            const state = await tx.read(key);
            if (state.row) continue;
            if (
                state.cache ||
                state.deleteLog ||
                state.journal ||
                state.conflict
            ) {
                await tx.commit(key, state, {});
            }
            await tx.dequeue(key);
        }
    });

    const present = (
        await run.store.items.bulkGet(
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
            ? await topLevelAncestor(run, root.parentItem)
            : undefined;
        const removed = await run.write(async (tx) => {
            const rootState = await tx.read(root.key);
            if (!rootState.row || isLocalRecreation(rootState)) return [];

            const subtree = [
                rootState.row,
                ...(await tx.descendants(root.key)),
            ];
            const states = new Map<string, KeyState>();
            for (const r of subtree) states.set(r.key, await tx.read(r.key));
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
            const now = run.nowISO();
            for (const r of subtree) {
                const state = states.get(r.key)!;
                if (members.has(r.key)) {
                    const old = state.conflict?.group;
                    if (old && old !== root.key)
                        await tx.leaveGroup(old, r.key);
                    await tx.commit(
                        r.key,
                        state,
                        joinGroup(state, libraryID, r.key, root.key, now),
                    );
                } else if (r.localOnly && members.has(r.parentItem)) {
                    // A local-only row under a kept member stays with it.
                } else {
                    if (state.conflict?.group)
                        await tx.leaveGroup(state.conflict.group, r.key);
                    await tx.commit(r.key, state, {});
                    await tx.dequeue(r.key);
                    gone.push(r);
                }
            }

            if (members.size > 0) {
                const existing = await tx.group(root.key);
                await tx.putGroup({
                    id: root.key,
                    root: root.key,
                    members: [
                        ...new Set([...(existing?.members ?? []), ...members]),
                    ],
                });
                run.log(
                    "warn",
                    `${root.key} was deleted in Zotero but holds local changes; kept as a conflict.`,
                );
            }
            return gone;
        });

        removedRows.push(...removed);
        if (removed.length > 0) {
            run.log(
                "debug",
                `Deleted ${root.key} and ${removed.length - 1} descendants.`,
            );
            if (survivor)
                run.changedItems.push({ libraryID, itemKey: survivor });
        }
    }

    // File I/O never runs inside a Dexie transaction.
    if (removedRows.length > 0) {
        // What goes with the rows (image files) never fails the sync.
        try {
            await run.onItemsRemoved(libraryID, removedRows);
        } catch (e) {
            run.log(
                "warn",
                `Cleaning up after ${removedRows.length} removed items failed`,
                { error: e },
            );
        }
    }
}

async function topLevelAncestor(
    run: LibraryRun,
    key: string,
): Promise<string | undefined> {
    const { libraryID } = run;
    const seen = new Set<string>();
    let row = await run.store.items.get([libraryID, key]);
    while (row?.parentItem && !seen.has(row.key)) {
        seen.add(row.key);
        row = await run.store.items.get([libraryID, row.parentItem]);
    }
    return row?.key;
}
