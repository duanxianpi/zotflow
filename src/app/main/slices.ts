import { CONNECTION_SETTINGS } from "modules/connection/contracts/settings";
import { SYNC_SETTINGS } from "modules/sync/contracts/settings";
import { WEBDAV_SETTINGS } from "modules/webdav/contracts/settings";

import type { SettingsSlice } from "modules/settings/contracts/slice";

/**
 * Every settings slice of the plugin (architecture decision 9). A module
 * that moves in declares its slice in its own `contracts/` and adds it
 * here; the store reads, upgrades and checks exactly these keys, and keeps
 * any other key of data.json as it is.
 */
export const SETTINGS_SLICES: readonly SettingsSlice<object>[] = [
    CONNECTION_SETTINGS,
    WEBDAV_SETTINGS,
    SYNC_SETTINGS,
];
