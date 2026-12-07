import { toDisposable } from "common/lifecycle";

import type { SettingDefinitionItem, SettingDefinitionPage } from "obsidian";
import type { Disposable } from "common/lifecycle";

/** One page of ZotFlow's settings tab, contributed by a feature. */
export interface SettingsPage {
    /** Unique among pages; `settings/core/page-ids` names those others add to. */
    readonly id: string;
    /** Pages are listed by `order`, then `id`. */
    readonly order: number;
    /** Built each time the tab draws, so it can show current state. */
    build(): SettingDefinitionPage;
}

/** Settings a feature adds to a page, its own or another feature's. */
export interface SettingsSection {
    /** Unique among sections; the owning feature's id is a good choice. */
    readonly id: string;
    /** The page it is on (`SettingsPage.id`); not shown while there is none. */
    readonly page: string;
    /** Sections follow the page's own settings, by `order`, then `id`. */
    readonly order: number;
    /** Built each time the tab draws, so it can show current state. */
    build(): SettingDefinitionItem[];
}

/** Where features add pages and sections (`ctx.settingsPages`). */
export interface SettingsPageSlots {
    register(page: SettingsPage): Disposable;
    registerSection(section: SettingsSection): Disposable;
    /**
     * Redraw the tab, if open: for a page that shows state other than
     * settings (a settings change redraws it already).
     */
    refresh(): void;
}

/**
 * The pages of the settings tab (architecture decision 15: the tab is a
 * host with a slot; it never imports the features that fill it), each with
 * the sections features put on it. Features that share a page do not know
 * each other. A control reads and writes settings by key through the tab,
 * so it reaches the settings store whichever feature drew it.
 */
export class SettingsPages implements SettingsPageSlots {
    private readonly pages = new Map<string, SettingsPage>();
    private readonly sections = new Map<string, SettingsSection>();
    private readonly listeners = new Set<() => void>();

    register(page: SettingsPage): Disposable {
        return this.add(this.pages, page, "page");
    }

    registerSection(section: SettingsSection): Disposable {
        return this.add(this.sections, section, "section");
    }

    refresh(): void {
        this.changed();
    }

    /** The pages in order, with their sections, built now. */
    build(): SettingDefinitionPage[] {
        const sections = inOrder(this.sections);
        return inOrder(this.pages).map((page) => {
            const built = page.build();
            const added = sections
                .filter((section) => section.page === page.id)
                .flatMap((section) => section.build());
            return added.length === 0
                ? built
                : { ...built, items: [...(built.items ?? []), ...added] };
        });
    }

    /** Call `listener` when a page or section comes or goes, or asks for a redraw. */
    onChange(listener: () => void): Disposable {
        this.listeners.add(listener);
        return toDisposable(() => this.listeners.delete(listener));
    }

    private add<T extends { readonly id: string }>(
        to: Map<string, T>,
        entry: T,
        kind: string,
    ): Disposable {
        if (to.has(entry.id)) {
            throw new Error(
                `Settings ${kind} ${entry.id} is already registered`,
            );
        }
        to.set(entry.id, entry);
        this.changed();
        return toDisposable(() => {
            if (to.get(entry.id) === entry) {
                to.delete(entry.id);
                this.changed();
            }
        });
    }

    private changed(): void {
        for (const listener of [...this.listeners]) listener();
    }
}

function inOrder<T extends { readonly id: string; readonly order: number }>(
    entries: ReadonlyMap<string, T>,
): T[] {
    return [...entries.values()].sort(
        (a, b) => a.order - b.order || a.id.localeCompare(b.id),
    );
}
