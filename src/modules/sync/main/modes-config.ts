import type { LibraryConfig } from "modules/sync/main/settings";
import type { LibrarySyncMode } from "modules/sync/shared/sync";

/** The modes the worker takes (`ConnectionConfig.syncModes`), from the settings. */
export function syncModes(
    librariesConfig: Readonly<Record<string, LibraryConfig>>,
): Record<string, LibrarySyncMode> {
    const out: Record<string, LibrarySyncMode> = {};
    for (const [id, config] of Object.entries(librariesConfig))
        out[id] = config.mode;
    return out;
}
