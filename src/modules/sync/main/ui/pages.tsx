import React from "react";

import { ConflictsPage } from "modules/sync/main/ui/ConflictsPage";
import { SyncGlance } from "modules/sync/main/ui/SyncSummary";
import { SyncPage } from "modules/sync/main/ui/SyncPage";
import { useOverview } from "modules/sync/main/ui/use-sync-data";
import { formatAgo, useNow } from "ui-kit/time";

import type { ActivityPage } from "modules/activity/main";
import type { ConflictSelection } from "modules/sync/main/conflict-selection";
import type { LibraryOverview } from "modules/sync/main/library-overview";
import type { SyncActivity } from "modules/sync/main/sync-activity";

/** The Activity Center's Sync page. It keeps `overview` current for both. */
export function syncPage(
    sync: SyncActivity,
    overview: LibraryOverview,
): ActivityPage {
    return {
        id: "sync",
        order: 10,
        label: "Sync",
        icon: "refresh-cw",
        whileOpen: () => overview.follow(),
        useStatus: () => {
            const now = useNow();
            const last = (useOverview(overview).loaded.data ?? []).reduce(
                (newest, { syncedAt }) =>
                    syncedAt > newest ? syncedAt : newest,
                "",
            );
            return last === "" ? {} : { note: formatAgo(last, now) };
        },
        Glance: ({ place }) => (
            <SyncGlance sync={sync} overview={overview} place={place} />
        ),
        Component: ({ open }) => (
            <SyncPage
                sync={sync}
                overview={overview}
                openConflicts={() => open("conflicts")}
            />
        ),
    };
}

/** The Activity Center's Conflicts page. */
export function conflictsPage(
    sync: SyncActivity,
    overview: LibraryOverview,
    selection: ConflictSelection,
): ActivityPage {
    return {
        id: "conflicts",
        order: 20,
        label: "Conflicts",
        icon: "git-merge",
        useStatus: () => ({
            waiting: (useOverview(overview).loaded.data ?? []).reduce(
                (n, { conflictCount }) => n + conflictCount,
                0,
            ),
        }),
        Component: () => <ConflictsPage sync={sync} selection={selection} />,
    };
}
