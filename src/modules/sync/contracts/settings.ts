import { defineSlice } from "modules/settings/rules/slice";

import type { LibrarySyncMode } from "modules/sync/contracts/sync";

/** One library's sync configuration (1.x's shape). */
export interface LibraryConfig {
    mode: LibrarySyncMode;
}

/**
 * Sync settings. Key names are 1.x's, so they carry over. 1.x's `autoSync`
 * and `syncInterval` wait for auto-sync (deferred); their stored values are
 * kept untouched in data.json.
 */
export interface SyncSettings {
    /** Each library's mode, by library id; the settings page fills in defaults. */
    librariesConfig: Record<string, LibraryConfig>;
}

const MODES: readonly unknown[] = ["bidirectional", "readonly", "ignored"];

function isLibrariesConfig(
    value: unknown,
): value is Record<string, LibraryConfig> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return false;
    }
    return Object.values(value).every(
        (entry) =>
            typeof entry === "object" &&
            entry !== null &&
            MODES.includes((entry as { mode?: unknown }).mode),
    );
}

export const SYNC_SETTINGS = defineSlice<SyncSettings>("sync", {
    librariesConfig: { area: "shared", default: {}, valid: isLibrariesConfig },
});
