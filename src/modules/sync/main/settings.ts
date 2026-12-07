import { defineSlice } from "modules/settings/core/slice";

import type { LibrarySyncMode } from "modules/sync/core/sync";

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
    /** The modes the user picked, by library id; a library without one syncs with its default. */
    librariesConfig: Record<string, LibraryConfig>;
}

const MODES: readonly unknown[] = ["bidirectional", "readonly", "ignored"];

/**
 * The entries are not checked: one that cannot be read must not drop the
 * others, or an ignored library would sync (see `storedMode`).
 */
function isLibrariesConfig(
    value: unknown,
): value is Record<string, LibraryConfig> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The mode the settings hold for a library, undefined when none. An entry
 * that cannot be read counts as ignored: the user chose something, and
 * ignoring writes nothing.
 */
export function storedMode(
    { librariesConfig }: Readonly<SyncSettings>,
    libraryID: number | string,
): LibrarySyncMode | undefined {
    if (!Object.hasOwn(librariesConfig, libraryID)) return undefined;
    const mode: unknown = (
        librariesConfig[libraryID] as { mode?: unknown } | null | undefined
    )?.mode;
    return MODES.includes(mode) ? (mode as LibrarySyncMode) : "ignored";
}

export const SYNC_SETTINGS = defineSlice<SyncSettings>("sync", {
    librariesConfig: { area: "shared", default: {}, valid: isLibrariesConfig },
});
