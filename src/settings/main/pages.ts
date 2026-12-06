import { toDisposable } from "shared/lifecycle";

import type { SettingDefinitionPage } from "obsidian";
import type { Disposable } from "shared/lifecycle";

/** One page of ZotFlow's settings tab, contributed by a feature. */
export interface SettingsPage {
    /** Unique among pages; the owning feature's id is a good choice. */
    readonly id: string;
    /** Pages are listed by `order`, then `id`. */
    readonly order: number;
    /** Built each time the tab draws, so it can show current state. */
    build(): SettingDefinitionPage;
}

/** Where features add pages (`ctx.settingsPages`). */
export interface SettingsPageSlots {
    register(page: SettingsPage): Disposable;
    /**
     * Redraw the tab, if open: for a page that shows state other than
     * settings (a settings change redraws it already).
     */
    refresh(): void;
}

/**
 * The pages of the settings tab (architecture decision 15: the tab is a
 * host with a slot; it never imports the features that fill it). A page's
 * controls read and write settings by key through the tab, so they reach
 * the settings store whichever feature drew them.
 */
export class SettingsPages implements SettingsPageSlots {
    private readonly pages = new Map<string, SettingsPage>();
    private readonly listeners = new Set<() => void>();

    register(page: SettingsPage): Disposable {
        if (this.pages.has(page.id)) {
            throw new Error(`Settings page ${page.id} is already registered`);
        }
        this.pages.set(page.id, page);
        this.changed();
        return toDisposable(() => {
            if (this.pages.get(page.id) === page) {
                this.pages.delete(page.id);
                this.changed();
            }
        });
    }

    refresh(): void {
        this.changed();
    }

    /** The pages in order, built now. */
    build(): SettingDefinitionPage[] {
        return [...this.pages.values()]
            .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
            .map((page) => page.build());
    }

    /** Call `listener` when a page comes or goes, or asks for a redraw. */
    onChange(listener: () => void): Disposable {
        this.listeners.add(listener);
        return toDisposable(() => this.listeners.delete(listener));
    }

    private changed(): void {
        for (const listener of [...this.listeners]) listener();
    }
}
