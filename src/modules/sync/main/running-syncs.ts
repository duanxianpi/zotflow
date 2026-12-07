import { isTerminal } from "modules/tasks/main";

import type { TaskMonitor } from "modules/tasks/main";

/** What syncs now. */
export interface Syncing {
    /** A sync of every library runs. */
    all: boolean;
    /** The libraries a sync of their own runs for. */
    libraries: ReadonlySet<number>;
}

/**
 * The syncs that run, from the click that asks for one to the end of its
 * task, whoever started it.
 */
export class RunningSyncs {
    private state: Syncing = { all: false, libraries: new Set() };
    /** Asked for, and not a task yet. */
    private readonly starting: { libraryID: number | undefined }[] = [];
    private readonly listeners = new Set<() => void>();
    private readonly unsubscribe: () => void;

    constructor(
        private readonly tasks: Pick<TaskMonitor, "getTasks" | "subscribe">,
    ) {
        this.unsubscribe = tasks.subscribe(() => this.update());
    }

    /** The same object until something changed. */
    readonly get = (): Syncing => this.state;

    readonly subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };

    /** Count a sync as running while `start` has yet to make it a task. */
    async during<T>(
        libraryID: number | undefined,
        start: () => Promise<T>,
    ): Promise<T> {
        const entry = { libraryID };
        this.starting.push(entry);
        this.update();
        try {
            return await start();
        } finally {
            this.starting.splice(this.starting.indexOf(entry), 1);
            this.update();
        }
    }

    dispose(): void {
        this.unsubscribe();
        this.listeners.clear();
    }

    private update(): void {
        const running = this.starting.map((s) => s.libraryID);
        for (const task of this.tasks.getTasks()) {
            if (task.type !== "sync" || isTerminal(task.status)) continue;
            const id = task.input?.libraryId;
            running.push(typeof id === "number" ? id : undefined);
        }
        const all = running.includes(undefined);
        const libraries = new Set(running.filter((id) => id !== undefined));
        const { state } = this;
        // A running task reports its progress often.
        if (
            all === state.all &&
            libraries.size === state.libraries.size &&
            [...libraries].every((id) => state.libraries.has(id))
        )
            return;
        this.state = { all, libraries };
        for (const listener of [...this.listeners]) listener();
    }
}
