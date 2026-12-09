import { toDisposable } from "common/lifecycle";

import type { ComponentType } from "react";
import type { Disposable } from "common/lifecycle";

/** What the Activity Center gives a page's component. */
export interface ActivityPageProps {
    /** Switch the Activity Center to another page. */
    open: (pageId: string) => void;
}

/** What the list of pages says about one of them. */
export interface PageStatus {
    /** How many things wait for the user. */
    waiting?: number;
    /** A few words where the list has the screen to itself: "2 running". */
    note?: string;
    /** The same in the sidebar, where there is room for a number: "2". */
    short?: string;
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
     * Called when the Activity Center opens, on whichever page; what it
     * returns, when it closes. To keep current what `useStatus` and
     * `Glance` show.
     */
    whileOpen?: () => () => void;
    /** A React hook: the page's status in the list of pages. */
    useStatus?: () => PageStatus;
    /**
     * The state of things at a glance, next to the list of pages: above it
     * where it has the screen to itself (`home`), below it in the sidebar.
     */
    Glance?: ComponentType<{ place: "home" | "sidebar" }>;
    /** The page: a `Page` (ui-kit), or panes with bars of their own. */
    Component: ComponentType<ActivityPageProps>;
}

/** Where features add Activity Center pages (`ctx.activity`). */
export interface ActivitySlots {
    register(page: ActivityPage): Disposable;
    /** Open the Activity Center, on `pageId` or where it was closed. */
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

/**
 * The page that is open, by id; undefined for the list of pages. Kept when
 * the Activity Center closes, so that it opens again where it was.
 */
export class OpenPage {
    private id: string | undefined;
    private readonly listeners = new Set<() => void>();

    readonly get = (): string | undefined => this.id;

    readonly subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };

    readonly set = (id: string | undefined): void => {
        if (id === this.id) return;
        this.id = id;
        for (const listener of [...this.listeners]) listener();
    };
}
