import type { LogLevel } from "app/protocol/hosts";
import type { Logger } from "app/main/context";

/** One log record. */
export interface LogEntry {
    id: string;
    timestamp: number;
    level: LogLevel;
    message: string;
    /** The service or component that wrote it. */
    context: string;
    details?: unknown;
}

/** The log, as the Logs page reads it. */
export interface LogList {
    /** Newest first; the same array until something changes. */
    readonly getEntries: () => readonly LogEntry[];
    readonly subscribe: (listener: () => void) => () => void;
    clear(): void;
}

const MAX_ENTRIES = 1000;

/**
 * The plugin's log: the newest entries in memory, for the Activity Center.
 * Errors also go to the console, where a user can copy them for a report;
 * the other levels would only be noise there. Lost when the plugin unloads.
 */
export class LogBuffer implements Logger, LogList {
    private entries: readonly LogEntry[] = [];
    private readonly listeners = new Set<() => void>();

    constructor(private readonly maxEntries = MAX_ENTRIES) {}

    log(
        level: LogLevel,
        message: string,
        context: string,
        details?: unknown,
    ): void {
        if (level === "error") {
            const args: unknown[] = [`[ZotFlow:${context}]`, message];
            if (details !== undefined) args.push(details);
            console.error(...args);
        }
        const entry: LogEntry = {
            id: crypto.randomUUID(),
            timestamp: Date.now(),
            level,
            message,
            context,
            details,
        };
        this.set([entry, ...this.entries.slice(0, this.maxEntries - 1)]);
    }

    readonly getEntries = (): readonly LogEntry[] => this.entries;

    readonly subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };

    clear(): void {
        this.set([]);
    }

    private set(entries: readonly LogEntry[]): void {
        this.entries = entries;
        for (const listener of [...this.listeners]) listener();
    }
}
