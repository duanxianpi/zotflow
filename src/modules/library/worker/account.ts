import { putAccount } from "modules/store/worker";

import type { AccountFacts } from "modules/backend/worker";
import type { IDBZoteroKey } from "modules/store/core/schema";
import type { ZotFlowDB } from "modules/store/worker";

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
