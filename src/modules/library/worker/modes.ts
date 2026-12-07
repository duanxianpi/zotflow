import type { LibrarySyncMode } from "modules/library/core/modes";
import type { SyncModesFacade } from "modules/library/protocol/rpc";

/** The modes the settings hold, by library id. */
type Modes = Readonly<Record<string, LibrarySyncMode>>;

/**
 * Each library's sync mode, in the worker's global layer. The main thread's
 * library feature pushes the modes from its settings whenever they change
 * (the worker never reads settings, architecture decision 9); every
 * connection reads them when it needs them. Living in the global layer, the
 * modes outlast a switch of connection, so an update is never lost to one.
 */
export class SyncModes {
    private modes: Modes | null = null;
    private readonly listeners = new Set<() => void>();

    /** Null until the main thread pushed them once. */
    current(): Modes | null {
        return this.modes;
    }

    set(modes: Modes): void {
        this.modes = modes;
        for (const listener of this.listeners) listener();
    }

    /** Follow every change; the returned function stops it. */
    onChange(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }
}

/** The global facade the main thread pushes the modes through. */
export function createSyncModesFacade(modes: SyncModes): SyncModesFacade {
    return { set: (next) => modes.set(next) };
}
