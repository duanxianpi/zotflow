import { toDisposable } from "shared/lifecycle";

import type { ComponentType } from "react";
import type { Disposable } from "shared/lifecycle";

/** What the Activity Center gives a page's component. */
export interface ActivityPageProps {
    /** Switch the Activity Center to another page. */
    open: (pageId: string) => void;
}

/**
 * One page of the Activity Center. A module registers its pages through
 * `ctx.activity`; the host never imports the modules that fill it
 * (architecture decision 15, as for the settings tab).
 */
export interface ActivityPage {
    id: string;
    /** Pages are listed by order, then id. */
    order: number;
    label: string;
    /** An Obsidian (Lucide) icon id. */
    icon: string;
    /**
     * A React hook giving the tab's badge count (0: none). The host calls
     * it while the Activity Center is open, on every page, so it stays
     * current while the page is not shown.
     */
    useBadge?: () => number;
    Component: ComponentType<ActivityPageProps>;
}

/** Where features add Activity Center pages (`ctx.activity`). */
export interface ActivitySlots {
    register(page: ActivityPage): Disposable;
    /** Open the Activity Center, on `pageId` or the first page. */
    open(pageId?: string): void;
}

/** The registered pages. `open` is the opener's business (the modal). */
export class ActivityPages {
    private readonly pages = new Map<string, ActivityPage>();
    private readonly listeners = new Set<() => void>();
    private sorted: readonly ActivityPage[] = [];

    register(page: ActivityPage): Disposable {
        if (this.pages.has(page.id)) {
            throw new Error(`Activity page ${page.id} is already registered`);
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

    /** The pages in order; the same array until a page comes or goes. */
    list(): readonly ActivityPage[] {
        return this.sorted;
    }

    /** Call `listener` when a page comes or goes. */
    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    private changed(): void {
        this.sorted = [...this.pages.values()].sort(
            (a, b) => a.order - b.order || a.id.localeCompare(b.id),
        );
        for (const listener of [...this.listeners]) listener();
    }
}
