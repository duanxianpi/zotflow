import React from "react";

import { Disposer } from "common/lifecycle";
import {
    ConflictsView,
    useConflictCount,
} from "modules/sync/main/ui/ConflictsView";
import { SyncActivity } from "modules/sync/main/sync-activity";
import { SyncView } from "modules/sync/main/ui/SyncView";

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

        disposer.add(
            ctx.activity.register({
                id: "sync",
                order: 10,
                label: "Sync",
                icon: "refresh-cw",
                Component: ({ open }) => (
                    <SyncView
                        sync={sync}
                        onOpenConflicts={() => open("conflicts")}
                    />
                ),
            }),
        );
        disposer.add(
            ctx.activity.register({
                id: "conflicts",
                order: 20,
                label: "Conflicts",
                icon: "git-merge",
                useBadge: () => useConflictCount(sync),
                Component: () => <ConflictsView sync={sync} />,
            }),
        );
        return disposer;
    },
};
