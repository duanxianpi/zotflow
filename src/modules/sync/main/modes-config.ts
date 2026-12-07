import { storedMode } from "modules/sync/main/settings";

import type { SyncSettings } from "modules/sync/main/settings";
import type { LibrarySyncMode } from "modules/sync/core/sync";

/** The modes the worker takes (`syncModes.set`), from the settings. */
export function syncModes(
    settings: Readonly<SyncSettings>,
): Record<string, LibrarySyncMode> {
    const out: Record<string, LibrarySyncMode> = {};
    for (const id of Object.keys(settings.librariesConfig)) {
        const mode = storedMode(settings, id);
        if (mode !== undefined) out[id] = mode;
    }
    return out;
}
