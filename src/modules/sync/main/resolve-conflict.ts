import type {
    ConflictItemInfo,
    ConflictResolution,
} from "modules/sync/protocol/conflicts";
import type { SyncActivity } from "modules/sync/main/sync-activity";

const RESOLVED_LABEL: Record<ConflictResolution, string> = {
    "keep-local": "kept local",
    "accept-remote": "accepted remote",
    "keep-local-copy": "kept local, all fields",
    "accept-remote-copy": "accepted remote, all fields",
};

/**
 * Carry out the user's decision on the conflict `entry` shows, say how it
 * went, and `reload` the list. A conflict that changed since it was shown is
 * not resolved: the reloaded list shows what it is now, for the user to
 * decide again. Returns whether it was resolved; not if the user, asked
 * whether to go ahead, said no.
 */
export async function resolveConflict(
    sync: Pick<
        SyncActivity,
        "conflicts" | "log" | "mayRecreate" | "notify" | "updated"
    >,
    entry: ConflictItemInfo,
    action: ConflictResolution,
    reload: () => Promise<void>,
): Promise<boolean> {
    const { libraryID, key, kind, group } = entry;
    try {
        if (
            kind === "remote-deleted" &&
            action === "keep-local" &&
            !(await sync.mayRecreate())
        ) {
            return false;
        }
        const { status } = await sync.conflicts.resolve(
            { libraryID, key, kind, group },
            action,
        );
        if (status === "changed") {
            sync.notify.notify(
                "warning",
                "This conflict has changed since it was shown. Nothing was resolved; check the list and choose again.",
            );
            // The worker wrote nothing, so it announces nothing: the count on
            // the tab would stay as it was.
            sync.updated();
            await reload();
            return false;
        }
        sync.log.log(
            "info",
            `Conflict resolved (${action}): ${key}`,
            "ConflictsView",
        );
        sync.notify.notify(
            "success",
            `Conflict resolved: ${RESOLVED_LABEL[action]}.`,
        );
        await reload();
        return true;
    } catch (e) {
        sync.log.log("error", "Conflict resolution failed", "ConflictsView", e);
        sync.notify.notify("error", "Failed to resolve conflict.");
        return false;
    }
}
