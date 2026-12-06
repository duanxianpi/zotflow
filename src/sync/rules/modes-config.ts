import type { LibraryConfig } from "sync/contracts/settings";
import type { LibrarySyncMode } from "sync/contracts/sync";

/** The modes the worker takes (`ConnectionConfig.syncModes`), from the settings. */
export function syncModes(
    librariesConfig: Readonly<Record<string, LibraryConfig>>,
): Record<string, LibrarySyncMode> {
    const out: Record<string, LibrarySyncMode> = {};
    for (const [id, config] of Object.entries(librariesConfig))
        out[id] = config.mode;
    return out;
}
