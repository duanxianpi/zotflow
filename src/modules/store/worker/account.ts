import type { IDBZoteroGroup, IDBZoteroKey } from "modules/store/core/schema";
import type { ZotFlowDB } from "modules/store/worker/db";

/**
 * Store an account in one transaction: its key row, its groups, and a
 * library row for each library not stored yet (`syncedAt` from `now`, as
 * 1.x gave a new row). A group's renaming is carried to its library row.
 * Groups the account left stay stored, as in 1.x.
 */
export async function putAccount(
    db: ZotFlowDB,
    key: IDBZoteroKey,
    groups: readonly IDBZoteroGroup[],
    now: () => string,
): Promise<void> {
    await db.transaction("rw", [db.keys, db.groups, db.libraries], async () => {
        await db.keys.put(key);
        await db.groups.bulkPut([...groups]);
        if ((await db.libraries.get(key.userID)) === undefined) {
            await db.libraries.add({
                id: key.userID,
                type: "user",
                name: "My Library",
                collectionVersion: 0,
                itemVersion: 0,
                syncedAt: now(),
            });
        }
        for (const group of groups) {
            const library = await db.libraries.get(group.id);
            if (library === undefined) {
                await db.libraries.add({
                    id: group.id,
                    type: "group",
                    name: group.name,
                    collectionVersion: 0,
                    itemVersion: 0,
                    syncedAt: now(),
                });
            } else if (library.name !== group.name) {
                await db.libraries.update(group.id, { name: group.name });
            }
        }
    });
}

/**
 * Keep the account's row under the fixed name `name`. 1.x, and 1.8's first
 * builds, named it by the raw API key: such a row of `userID` (the one of
 * `apiKey`, if there are several) takes the new name, and the account's
 * rows under keys go, so none of its keys stays in the database. Rows of
 * other accounts are not this connection's: a 1.x vault may still use
 * `zotflow-dev` with one.
 */
export async function adoptAccountRow(
    db: ZotFlowDB,
    name: string,
    userID: number,
    apiKey: string,
): Promise<void> {
    await db.transaction("rw", db.keys, async () => {
        const byKey = (await db.keys.toArray()).filter(
            (row) => row.userID === userID && row.key !== name,
        );
        const row = byKey.find((r) => r.key === apiKey) ?? byKey[0];
        if (row === undefined) return;
        if ((await db.keys.get(name)) === undefined)
            await db.keys.put({ ...row, key: name });
        await db.keys.bulkDelete(byKey.map((r) => r.key));
    });
}
