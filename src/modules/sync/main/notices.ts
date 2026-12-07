import type { NoticeType } from "app/main/context";
import type { ITaskInfo } from "modules/tasks/core/tasks";

/** One notice to show. */
export interface SyncNotice {
    type: NoticeType;
    message: string;
}

/**
 * The notices a finished sync task shows: 1.x's, word for word. The 1.x
 * worker sent them itself; here the main thread builds them from the
 * task's final state. A cancelled sync is reported as 1.x reported an
 * abort. New in 1.8: warnings when changes wait, for desktop Zotero to
 * allow uploads or because a library takes none, and no success when no
 * library synced.
 */
export function syncNotices(task: ITaskInfo): SyncNotice[] {
    switch (task.status) {
        case "completed": {
            const failures = task.result?.failures ?? [];
            const failCount = task.result?.failCount ?? failures.length;
            const blocked = Number(task.result?.details?.uploadsBlocked ?? 0);
            const waiting: SyncNotice[] =
                blocked > 0
                    ? [
                          {
                              type: "warning",
                              message: `Changes in ${blocked === 1 ? "1 library" : `${blocked} libraries`} wait for write permission from Zotero. In ZotFlow's settings, click Authorize under Zotero.`,
                          },
                      ]
                    : [];
            const refused = (task.result?.warnings ?? []).map(
                (w): SyncNotice => ({
                    type: "warning",
                    message: `${w.subject} cannot be changed now, so your changes there wait. New changes from Zotero were downloaded. (${w.message})`,
                }),
            );
            waiting.push(...refused);
            if (failCount === 0 && task.result?.successCount === 0) {
                return [
                    {
                        type: "info",
                        message:
                            "Nothing was synced: no library is set to sync.",
                    },
                ];
            }
            if (failCount === 0 && refused.length > 0) return waiting;
            if (failCount === 0) {
                return [
                    {
                        type: "success",
                        message: "Sync completed successfully!",
                    },
                    ...waiting,
                ];
            }
            return [
                ...waiting,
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
