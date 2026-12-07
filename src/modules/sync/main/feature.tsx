import React from "react";

import { Disposer } from "common/lifecycle";
import {
    ConflictsView,
    useConflictCount,
} from "modules/sync/main/ConflictsView";
import { SyncActivity } from "modules/sync/main/sync-activity";
import { SyncView } from "modules/sync/main/SyncView";
import { syncModes } from "modules/sync/main/modes-config";
import { SYNC_SETTINGS } from "modules/sync/main/settings";
import { SyncSettingsPage } from "modules/sync/main/settings-page";

import type { Feature } from "app/main/context";
import type { LibrarySyncMode } from "modules/sync/core/sync";

/**
 * Sync on the main thread: the "Sync all libraries" command, the notices
 * of a finished sync, the Sync settings page, and the Activity Center's
 * Sync and Conflicts pages.
 */
export const syncFeature: Feature = {
    id: "sync",
    register(ctx) {
        const disposer = new Disposer((error) =>
            ctx.log.log("error", "Disposing failed", "Sync", error),
        );
        // Each library's mode, pushed to the worker now and on every change.
        const pushModes = (modes: Record<string, LibrarySyncMode>) =>
            ctx.worker.syncModes
                .set(modes)
                .catch((error) =>
                    ctx.log.log(
                        "error",
                        "Failed to pass the sync modes to the worker",
                        "Sync",
                        error,
                    ),
                );
        void pushModes(syncModes(ctx.settings.get(SYNC_SETTINGS)));

        const sync = disposer.add(
            new SyncActivity({
                app: ctx.app,
                sync: ctx.worker.sync,
                conflicts: ctx.worker.conflicts,
                events: ctx.events,
                pendingEdits: ctx.pendingEdits,
                log: ctx.log,
                notify: ctx.notify,
            }),
        );
        disposer.add(
            ctx.settings.watch(SYNC_SETTINGS, syncModes, (modes) => {
                // A library no longer ignored has changes to ask for.
                void pushModes(modes).then(() =>
                    sync.updated({ remote: true }),
                );
            }),
        );

        const page = new SyncSettingsPage({
            sync: ctx.worker.sync,
            settings: ctx.settings,
            log: ctx.log,
            notify: ctx.notify,
            redraw: () => ctx.settingsPages.refresh(),
        });
        disposer.add(ctx.settingsPages.register(page));
        disposer.add(sync.onUpdate(() => void page.load()));
        void page.load();

        ctx.plugin.addCommand({
            id: "sync-all-libraries",
            name: "Sync all libraries",
            callback: async () => {
                try {
                    const taskId = await sync.start();
                    ctx.notify.notify(
                        "info",
                        `Sync started (task ${taskId.slice(0, 8)})`,
                    );
                } catch (error) {
                    ctx.notify.notify("error", "Failed to start sync");
                    ctx.log.log("error", "Failed to start sync", "Sync", error);
                }
            },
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
