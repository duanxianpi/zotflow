/** The settings module's main-thread side, as the app and features import it. */
export { SettingsStore, DEVICE_RESET_MESSAGE } from "settings/main/store";
export type {
    Settings,
    SettingsBackends,
    SettingsStoreOptions,
} from "settings/main/store";
export { SettingsPages } from "settings/main/pages";
export type { SettingsPage, SettingsPageSlots } from "settings/main/pages";
export { ZotFlowSettingTab } from "settings/main/settings-tab";
export { obsidianBackends } from "settings/main/obsidian-backends";
