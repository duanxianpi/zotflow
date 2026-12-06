/** A log that records every line, for assertions (`log.logsAt("warn")`). */
export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogRecord {
    level: LogLevel;
    message: string;
    details?: Record<string, unknown>;
}

export interface FakeLog {
    /** Pass as the `log` of the code under test. */
    log: (
        level: LogLevel,
        message: string,
        details?: Record<string, unknown>,
    ) => void;
    /** Every line, in order. */
    logs: LogRecord[];
    logsAt(level: LogLevel): LogRecord[];
    clear(): void;
}

export function createFakeLog(): FakeLog {
    const logs: LogRecord[] = [];
    return {
        log: (level, message, details) => {
            logs.push({ level, message, details });
        },
        logs,
        logsAt: (level) => logs.filter((l) => l.level === level),
        clear() {
            logs.length = 0;
        },
    };
}
