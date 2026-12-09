import { shownState } from "modules/sync/main/conflict-entries";

import type { ConflictAction } from "modules/sync/protocol/conflicts";
import type { ConflictEntry } from "modules/sync/main/conflict-entries";

/** What the user has chosen for a conflict and not carried out yet. */
export interface ConflictChoice {
    /** Every resolution gives something up, so nothing is preselected. */
    side: ConflictAction | null;
    /** The side for every field, not only those in conflict. */
    all: boolean;
}

const NO_CHOICE: ConflictChoice = { side: null, all: false };

export interface SelectionState {
    /** The conflict that is open, by id; null for the list. */
    selected: string | null;
    /** A resolution is being carried out. */
    resolving: boolean;
}

/**
 * Where the user is on the Conflicts page: the open conflict and the choices
 * made. It outlives the page, so that closing the Activity Center to look at
 * a note loses nothing. Not stored: it is gone when Obsidian closes.
 */
export class ConflictSelection {
    private state: SelectionState = { selected: null, resolving: false };
    private entries: ConflictEntry[] = [];
    private readonly choices = new Map<
        string,
        { choice: ConflictChoice; madeFor: string }
    >();
    /** The conflict the user last resolved: the list moves on from it. */
    private decided: string | null = null;
    private readonly listeners = new Set<() => void>();

    /** The same object until something changed. */
    readonly get = (): SelectionState => this.state;

    readonly subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };

    choiceFor(entry: ConflictEntry): ConflictChoice {
        return this.choices.get(entry.id)?.choice ?? NO_CHOICE;
    }

    /** Open a conflict, or the list. */
    readonly select = (id: string | null): void => {
        this.decided = null;
        this.set({ selected: id });
    };

    /** Choose for `entry` as it is shown; opens it, if only the list is. */
    choose(entry: ConflictEntry, change: Partial<ConflictChoice>): void {
        this.choices.set(entry.id, {
            choice: { ...this.choiceFor(entry), ...change },
            madeFor: shownState(entry),
        });
        this.set({ selected: entry.id });
    }

    /**
     * The conflicts were read again. A choice for one that is gone or has
     * changed is dropped. The open one stays open; when the user resolved
     * it, the one that took its place opens, else the list.
     */
    update(entries: ConflictEntry[]): void {
        for (const [id, { madeFor }] of [...this.choices]) {
            const entry = entries.find((e) => e.id === id);
            if (!entry || shownState(entry) !== madeFor)
                this.choices.delete(id);
        }
        const { selected } = this.state;
        let next = selected;
        if (selected !== null && !entries.some((e) => e.id === selected)) {
            const position = this.entries.findIndex((e) => e.id === selected);
            next =
                this.decided === selected && position >= 0
                    ? (entries[Math.min(position, entries.length - 1)]?.id ??
                      null)
                    : null;
            this.decided = null;
        }
        this.entries = entries;
        this.set({ selected: next });
    }

    /** Carry out a resolution of `entry`; `run` says whether it was resolved. */
    async resolve(
        entry: ConflictEntry,
        run: () => Promise<boolean>,
    ): Promise<boolean> {
        this.decided = entry.id;
        this.set({ selected: entry.id, resolving: true });
        let resolved = false;
        try {
            resolved = await run();
            return resolved;
        } finally {
            // The list may be read before or after this.
            if (!resolved) this.decided = null;
            this.set({ resolving: false });
        }
    }

    private set(change: Partial<SelectionState>): void {
        this.state = { ...this.state, ...change };
        for (const listener of [...this.listeners]) listener();
    }
}
