import { Disposer } from "common/lifecycle";
import { ConflictSelection } from "modules/sync/main/conflict-selection";
import { LibraryOverview } from "modules/sync/main/library-overview";
import { SyncActivity } from "modules/sync/main/sync-activity";
import { conflictsPage, syncPage } from "modules/sync/main/ui/pages";

import type { Feature } from "app/main/context";

/**
 * Sync on the main thread: the "Sync all libraries" command, the notices
 * of a finished sync, and the Activity Center's Sync and Conflicts pages.
 */
export const syncFeature: Feature = {
    id: "sync",
    register(ctx) {
        const disposer = new Disposer((error) =>
            ctx.log.log("error", "Disposing failed", "Sync", error),
        );
        const sync = disposer.add(
            new SyncActivity({
                app: ctx.app,
                sync: ctx.worker.sync,
                conflicts: ctx.worker.conflicts,
                onDesktopZotero: async () =>
                    (await ctx.worker.connection.info()).backend === "local",
                tasks: ctx.worker.tasks,
                events: ctx.events,
                pendingEdits: ctx.pendingEdits,
                log: ctx.log,
                notify: ctx.notify,
            }),
        );
        ctx.plugin.addCommand({
            id: "sync-all-libraries",
            name: "Sync all libraries",
            callback: () => void sync.start(),
        });

        const overview = new LibraryOverview(sync);
        disposer.add(ctx.activity.register(syncPage(sync, overview)));
        disposer.add(
            ctx.activity.register(
                conflictsPage(sync, overview, new ConflictSelection()),
            ),
        );
        return disposer;
    },
};
