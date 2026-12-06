import { DEVICE_STORAGE_KEY } from "modules/settings/shared/files";

import type { Plugin } from "obsidian";
import type { SettingsBackends } from "modules/settings/main/store";

/** The settings stores of a running plugin. */
export function obsidianBackends(plugin: Plugin): SettingsBackends {
    const { app } = plugin;
    return {
        data: {
            load: () => plugin.loadData(),
            save: (data) => plugin.saveData(data),
        },
        device: {
            load: () => app.loadLocalStorage(DEVICE_STORAGE_KEY) as unknown,
            save: (data) => app.saveLocalStorage(DEVICE_STORAGE_KEY, data),
        },
        secrets: {
            get: (id) => app.secretStorage.getSecret(id),
            set: (id, value) => app.secretStorage.setSecret(id, value),
        },
    };
}
