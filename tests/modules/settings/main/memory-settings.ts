/** A real SettingsStore over in-memory backends, for feature tests. */
import { vi } from "vitest";

import { SettingsStore } from "modules/settings/main/store";

import type { SettingsBackends } from "modules/settings/main/store";
import type { SettingsSlice } from "modules/settings/shared/slice-types";

export async function memorySettings(
    slices: readonly SettingsSlice<object>[],
    secrets: Record<string, string> = {},
): Promise<SettingsStore> {
    let device: unknown = { version: 1, values: {} };
    const secretMap = new Map(Object.entries(secrets));
    const backends: SettingsBackends = {
        data: {
            load: async () => ({ version: 2, settings: {} }),
            save: async () => {},
        },
        device: {
            load: () => structuredClone(device),
            save: (d) => {
                device = structuredClone(d);
            },
        },
        secrets: {
            get: (id) => secretMap.get(id) ?? null,
            set: (id, value) => secretMap.set(id, value),
        },
    };
    return SettingsStore.open({
        backends,
        slices,
        log: { log: vi.fn() },
        notify: { notify: vi.fn() },
    });
}
