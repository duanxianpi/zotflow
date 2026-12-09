import { ZOTFLOW_ICON } from "ui-kit/logo";

import type { Feature } from "app/main/context";

/** How the user opens the Activity Center: the ribbon icon and a command (1.x's). */
export const activityFeature: Feature = {
    id: "activity",
    register(ctx) {
        ctx.plugin.addRibbonIcon(ZOTFLOW_ICON, "ZotFlow: Activity Center", () =>
            ctx.activity.open(),
        );
        ctx.plugin.addCommand({
            id: "open-activity-center",
            name: "Open Activity Center",
            callback: () => ctx.activity.open(),
        });
        // Obsidian removes the ribbon icon and the command on unload.
        return { dispose() {} };
    },
};
