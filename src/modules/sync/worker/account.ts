import Dexie from "dexie";

import { groupLibraryAccess, userLibraryAccess } from "modules/backend/worker";
import { putAccount } from "modules/store/worker";
import { effectiveMode, libraryModes } from "modules/sync/core/modes";

import type { AccountFacts } from "modules/backend/worker";
import type { LibraryAccess } from "modules/backend/worker";
import type { IDBZoteroKey } from "modules/store/core/schema";
import type { ZotFlowDB } from "modules/store/worker";
import type { StoredModes } from "modules/sync/worker/library";
import type { LibraryRow } from "modules/sync/protocol/libraries";

/** A version-0 library row's sync time: the time it was first stored (1.x). */
function nowSeconds(): string {
    return new Date().toISOString().split(".")[0] + "Z";
}

/**
 * Store what the server said about the account: its row (under the fixed
 * name `rowKey`), its groups and their libraries (`putAccount`). Returns
 * the row.
 *
 * The personal library keeps the ID it was first stored under: desktop
 * Zotero signed in to no account is user 0, and stays library 0 here when
 * it signs in later (`/users/0` keeps working; decision of 2026-12-07).
 */
export async function storeAccount(
    store: ZotFlowDB,
    rowKey: string,
    facts: AccountFacts,
    now: () => string = nowSeconds,
): Promise<IDBZoteroKey> {
    const stored = await store.keys.get(rowKey);
    const row: IDBZoteroKey = {
        key: rowKey,
        userID: stored?.userID ?? facts.userID,
        username: facts.username,
        displayName: facts.displayName,
        access: facts.access,
        joinedGroups: facts.groups.map((g) => g.id),
    };
    await putAccount(store, row, facts.groups, now);
    return row;
}

/**
 * The account's libraries as the settings page and the Sync page list
 * them: the user's library first (when the key may read it), then each
 * stored group. `modes` holds the configured modes (null: not here yet).
 */
export async function libraryRows(
    store: ZotFlowDB,
    key: IDBZoteroKey | undefined,
    modes: StoredModes,
): Promise<LibraryRow[]> {
    if (key === undefined) return [];
    const rows: LibraryRow[] = [];

    const row = async (
        id: number,
        type: "user" | "group",
        name: string,
        access: LibraryAccess,
    ): Promise<LibraryRow> => {
        const choice = libraryModes(access.library, access.write);
        const library = await store.libraries.get(id);
        return {
            id,
            type,
            name,
            canRead: access.library,
            canWrite: access.write,
            hasNotesAccess: access.notes,
            allowedModes: choice.allowed,
            defaultMode: choice.defaultMode,
            mode: effectiveMode(modes?.[id], choice),
            syncedAt: library?.syncedAt ?? "",
            ...(await countLocalChanges(store, id)),
        };
    };

    if (key.access?.user) {
        rows.push(
            await row(key.userID, "user", "My Library", userLibraryAccess(key)),
        );
    }
    for (const groupID of key.joinedGroups ?? []) {
        const group = await store.groups.get(groupID);
        if (group === undefined) continue;
        rows.push(
            await row(
                group.id,
                "group",
                group.name,
                groupLibraryAccess(key, groupID),
            ),
        );
    }
    return rows;
}

/** What a sync would upload from a library, and what waits on the user. */
export async function countLocalChanges(
    store: ZotFlowDB,
    libraryID: number,
): Promise<{ pushCount: number; conflictCount: number }> {
    const range: [[number, unknown], [number, unknown]] = [
        [libraryID, Dexie.minKey],
        [libraryID, Dexie.maxKey],
    ];
    const [created, updated, deletes, conflicts] = await Promise.all([
        store.items
            .where("[libraryID+syncStatus]")
            .equals([libraryID, "created"])
            .count(),
        store.items
            .where("[libraryID+syncStatus]")
            .equals([libraryID, "updated"])
            .count(),
        store.syncDeleteLog
            .where("[libraryID+key]")
            .between(...range)
            .primaryKeys(),
        store.syncConflicts
            .where("[libraryID+key]")
            .between(...range)
            .toArray(),
    ]);
    // A pending delete in conflict waits on the user, not on a sync.
    const inConflict = new Set(conflicts.map((c) => c.key));
    const pendingDeletes = deletes.filter(
        ([, key]) => !inConflict.has(key),
    ).length;
    // A remote deletion's members are resolved together: one conflict.
    const conflictCount = new Set(
        conflicts.map((c) => (c.group ? `group:${c.group}` : c.key)),
    ).size;
    return { pushCount: created + updated + pendingDeletes, conflictCount };
}
