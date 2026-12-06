import type { IDBZoteroGroup, IDBZoteroKey } from "modules/store/shared/schema";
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
