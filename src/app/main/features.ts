import { activityFeature } from "modules/activity/main";
import { connectionFeature } from "modules/connection/main";
import { libraryFeature } from "modules/library/main";
import { syncFeature } from "modules/sync/main";
import { tasksFeature } from "modules/tasks/main";
import { webDavFeature } from "modules/webdav/main";

import type { Feature } from "app/main/context";

/**
 * Every main-thread feature, in registration order (architecture decision
 * 7). A module that moves in adds its feature here; nothing else needs to
 * know it exists. Disposal runs in the reverse order.
 */
export const FEATURES: readonly Feature[] = [
    connectionFeature,
    libraryFeature,
    webDavFeature,
    activityFeature,
    tasksFeature,
    syncFeature,
];
