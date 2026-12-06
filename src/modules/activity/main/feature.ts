import { addIcon } from "obsidian";

import type { Feature } from "app/main/context";

/** The ribbon's icon (1.x's `zotero-icon`). */
const ZOTERO_ICON = `<path style="fill:none;fill-opacity:1;stroke:currentColor;stroke-width:8.33331;stroke-linecap:round;stroke-linejoin:round;stroke-dasharray:none;stroke-opacity:1" d="m 17.213858,8.3334232 h 65.067213 l 5.218851,9.8385298 -44.69689,56.088003 H 87.163227 V 91.666577 H 17.550592 L 12.500086,81.155337 56.607743,25.992326 H 17.045509 Z"/>`;

/** How the user opens the Activity Center: the ribbon icon and a command (1.x's). */
export const activityFeature: Feature = {
    id: "activity",
    register(ctx) {
        addIcon("zotero-icon", ZOTERO_ICON);
        ctx.plugin.addRibbonIcon(
            "zotero-icon",
            "ZotFlow: Activity Center",
            () => ctx.activity.open(),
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
