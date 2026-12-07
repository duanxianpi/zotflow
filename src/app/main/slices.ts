import { CONNECTION_SETTINGS } from "modules/connection/main";
import { LIBRARY_SETTINGS } from "modules/library/main";
import { WEBDAV_SETTINGS } from "modules/webdav/main";

import type { SettingsSlice } from "modules/settings/core/slice-types";

/**
 * Every settings slice of the plugin (architecture decision 9). A module
 * that moves in declares its slice in its own `main/settings.ts` and adds it
 * here; the store reads, upgrades and checks exactly these keys, and keeps
 * any other key of data.json as it is.
 */
export const SETTINGS_SLICES: readonly SettingsSlice<object>[] = [
    CONNECTION_SETTINGS,
    LIBRARY_SETTINGS,
    WEBDAV_SETTINGS,
];
