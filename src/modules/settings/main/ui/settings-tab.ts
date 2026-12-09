import { PluginSettingTab } from "obsidian";

import { Disposer } from "common/lifecycle";
import { ZOTFLOW_ICON } from "ui-kit/logo";

import type { App, Plugin, SettingDefinitionItem } from "obsidian";
import type { SettingsPages } from "modules/settings/main/pages";
import type { SettingsStore } from "modules/settings/main/store";
import type { Disposable } from "common/lifecycle";

/**
 * ZotFlow's settings tab (Obsidian's declarative settings, 1.13): the
 * registered pages, with every control reading and writing the settings
 * store by key. It redraws when a page comes or goes and when the settings
 * change (also from outside, after data.json synced).
 */
export class ZotFlowSettingTab extends PluginSettingTab implements Disposable {
    /**
     * For the sidebar of Obsidian's settings, which has a rule of its own
     * that hides the icons of community plugins (1.15.1).
     */
    override icon = ZOTFLOW_ICON;
    private readonly subscriptions = new Disposer(() => {});

    constructor(
        app: App,
        plugin: Plugin,
        private readonly pages: SettingsPages,
        private readonly store: SettingsStore,
    ) {
        super(app, plugin);
        this.subscriptions.add(pages.onChange(() => this.update()));
        this.subscriptions.add(store.onAnyChange(() => this.update()));
    }

    override getSettingDefinitions(): SettingDefinitionItem[] {
        return this.pages.build();
    }

    override getControlValue(key: string): unknown {
        return this.store.readKey(key);
    }

    override async setControlValue(key: string, value: unknown): Promise<void> {
        await this.store.writeKey(key, value);
    }

    dispose(): void {
        this.subscriptions.dispose();
    }
}
