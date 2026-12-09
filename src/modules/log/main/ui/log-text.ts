import { ZotFlowError } from "common/error";
import { formatWhen } from "ui-kit/time";

import type { LogEntry } from "modules/log/main/log-buffer";

/** What the user wants to see of the log. */
export interface LogFilter {
    /** Only warnings and errors. */
    problems: boolean;
    search: string;
}

export function filterLog(
    entries: readonly LogEntry[],
    { problems, search }: LogFilter,
): LogEntry[] {
    const wanted = search.trim().toLowerCase();
    return entries.filter(
        ({ level, message, context }) =>
            (!problems || level === "warn" || level === "error") &&
            `${context} ${message}`.toLowerCase().includes(wanted),
    );
}

/** The entries of each day, in the order they come in. */
export function groupByDay(
    entries: readonly LogEntry[],
    now = Date.now(),
): { day: string; entries: LogEntry[] }[] {
    const days: { day: string; entries: LogEntry[] }[] = [];
    for (const entry of entries) {
        // "Today, 11:02" without the time.
        const day = formatWhen(entry.timestamp, now).replace(
            /, \d\d:\d\d$/,
            "",
        );
        const last = days.at(-1);
        if (last?.day === day) last.entries.push(entry);
        else days.push({ day, entries: [entry] });
    }
    return days;
}

const two = (n: number) => String(n).padStart(2, "0");

/** "11:02:45" */
export function clockTime(timestamp: number): string {
    const date = new Date(timestamp);
    return [date.getHours(), date.getMinutes(), date.getSeconds()]
        .map(two)
        .join(":");
}

/** What an entry has besides its message; "" if nothing. */
export function detailsText(details: unknown): string {
    if (details === undefined || details === null) return "";
    if (details instanceof Error) return errorText(details);
    return typeof details === "string" ? details : json(details);
}

/** An entry for a bug report. */
export function entryText(entry: LogEntry): string {
    const date = new Date(entry.timestamp);
    const day = [
        date.getFullYear(),
        two(date.getMonth() + 1),
        two(date.getDate()),
    ].join("-");
    const line = `${day} ${clockTime(entry.timestamp)} ${entry.level.toUpperCase()} [${entry.context}] ${entry.message}`;
    const details = detailsText(entry.details);
    return details === "" ? line : `${line}\n${details}`;
}

function errorText(error: Error): string {
    const { code, data } =
        error instanceof ZotFlowError
            ? error
            : { code: undefined, data: undefined };
    return [
        `${error.name}${code === undefined ? "" : ` (${code})`}: ${error.message}`,
        data === undefined ? "" : json(data),
        frames(error),
    ]
        .filter((part) => part !== "")
        .join("\n");
}

/** The stack without the message: Chromium puts it on top, iOS does not. */
function frames({ stack = "", message }: Error): string {
    const first = stack.search(/^\s+at /m);
    if (first !== -1) return stack.slice(first).replace(/^\n+/, "");
    return stack.includes(message) ? "" : stack.trim();
}

function json(value: unknown): string {
    try {
        return (
            JSON.stringify(
                value,
                // An error has nothing JSON would show.
                (_key, part: unknown) =>
                    part instanceof Error
                        ? `${part.name}: ${part.message}`
                        : part,
                2,
            ) ?? String(value)
        );
    } catch {
        return String(value);
    }
}
