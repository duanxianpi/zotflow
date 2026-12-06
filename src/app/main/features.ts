import { connectionFeature } from "connection/main";
import { webDavFeature } from "webdav/main";

import type { Feature } from "app/main/context";

/**
 * Every main-thread feature, in registration order (architecture decision
 * 7). A module that moves in adds its feature here; nothing else needs to
 * know it exists. Disposal runs in the reverse order.
 */
export const FEATURES: readonly Feature[] = [connectionFeature, webDavFeature];
