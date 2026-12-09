import type { ITaskInfo } from "modules/tasks/core/tasks";

/** How a finished task went; `partly`: done, but a part of it was not. */
export type TaskEnd = "done" | "partly" | "failed" | "cancelled";

export function taskEnd({ status, result }: ITaskInfo): TaskEnd {
    if (status !== "completed")
        return status === "cancelled" ? "cancelled" : "failed";
    return (result?.failCount ?? 0) > 0 || (result?.warnings ?? []).length > 0
        ? "partly"
        : "done";
}

/** A line on how the task went, below its name; "" when the name says it all. */
export function taskLine(task: ITaskInfo): string {
    const { status, result, error } = task;
    if (status === "failed") return error ?? "";
    if (status !== "completed" || !result) return "";
    const parts: string[] = [];
    const changed = result.details?.changedItems;
    if (typeof changed === "number" && changed > 0)
        parts.push(
            changed === 1 ? "1 item changed" : `${changed} items changed`,
        );
    const warnings = (result.warnings ?? []).length;
    if (result.failCount > 0) parts.push(`${result.failCount} failed`);
    if (warnings > 0)
        parts.push(warnings === 1 ? "1 warning" : `${warnings} warnings`);
    return parts.join(", ");
}

/** What went wrong, part by part. */
export function taskProblems({ result }: ITaskInfo): string[] {
    return [...(result?.failures ?? []), ...(result?.warnings ?? [])].map(
        ({ subject, message }) => `${subject}: ${message}`,
    );
}

/** "0.4 s", "18 s", "1 min 50 s"; "" while it has not ended. */
export function taskDuration({ startTime, endTime }: ITaskInfo): string {
    if (startTime === undefined || endTime === undefined) return "";
    const ms = Math.max(endTime - startTime, 0);
    if (ms < 10_000) return `${(ms / 1000).toFixed(1)} s`;
    const seconds = Math.round(ms / 1000);
    return seconds < 60
        ? `${seconds} s`
        : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}
