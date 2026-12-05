import type { LogLevel } from "app/contracts/hosts";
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

const MAX_ENTRIES = 1000;

/**
 * The plugin's log: the newest entries in memory, for the Activity Center.
 * Errors also go to the console, where a user can copy them for a report;
 * the other levels would only be noise there. Lost when the plugin unloads.
 */
export class LogBuffer implements Logger {
    private readonly _entries: LogEntry[] = [];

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
        this._entries.unshift({
            id: crypto.randomUUID(),
            timestamp: Date.now(),
            level,
            message,
            context,
            details,
        });
        if (this._entries.length > this.maxEntries) this._entries.pop();
    }

    /** Newest first. */
    get entries(): readonly LogEntry[] {
        return this._entries;
    }

    clear(): void {
        this._entries.length = 0;
    }
}
