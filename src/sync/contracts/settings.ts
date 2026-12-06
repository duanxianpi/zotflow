import { defineSlice } from "settings/rules/slice";

import type { LibrarySyncMode } from "sync/contracts/sync";

/** One library's sync configuration (1.x's shape). */
export interface LibraryConfig {
    mode: LibrarySyncMode;
}

/** Sync settings. Key names are 1.x's, so they carry over. */
export interface SyncSettings {
    /** Each library's mode, by library id; the settings page fills in defaults. */
    librariesConfig: Record<string, LibraryConfig>;
    /** Sync on a timer. */
    autoSync: boolean;
    /** Minutes between automatic syncs. */
    syncInterval: number;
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

function isInterval(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value >= 1;
}

export const SYNC_SETTINGS = defineSlice<SyncSettings>("sync", {
    librariesConfig: { area: "shared", default: {}, valid: isLibrariesConfig },
    autoSync: { area: "shared", default: false },
    syncInterval: { area: "shared", default: 30, valid: isInterval },
});
