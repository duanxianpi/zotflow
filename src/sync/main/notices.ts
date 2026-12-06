import type { NoticeType } from "app/main/context";
import type { ITaskInfo } from "tasks/contracts/tasks";

/** One notice to show. */
export interface SyncNotice {
    type: NoticeType;
    message: string;
}

/**
 * The notices a finished sync task shows: 1.x's, word for word. The 1.x
 * worker sent them itself; here the main thread builds them from the
 * task's final state. A cancelled sync is reported as 1.x reported an
 * abort.
 */
export function syncNotices(task: ITaskInfo): SyncNotice[] {
    switch (task.status) {
        case "completed": {
            const failures = task.result?.failures ?? [];
            const failCount = task.result?.failCount ?? failures.length;
            if (failCount === 0) {
                return [
                    {
                        type: "success",
                        message: "Sync completed successfully!",
                    },
                ];
            }
            return [
                ...failures.map((f): SyncNotice => ({
                    type: "error",
                    message: `Library ${f.subject} Sync Failed: ${f.message}`,
                })),
                {
                    type: "info",
                    message: `Sync finished with ${failCount} errors.`,
                },
            ];
        }
        case "failed":
            return [
                {
                    type: "error",
                    message: `Critical Sync Failure: ${task.error ?? "Unknown error"}`,
                },
            ];
        case "cancelled":
            return [
                { type: "error", message: "Critical Sync Failure: Aborted" },
            ];
        default:
            return [];
    }
}
