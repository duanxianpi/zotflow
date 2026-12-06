/** The notices of a finished sync: 1.x's, built from the task's end state. */
import { describe, test, expect } from "vitest";

import { syncNotices } from "sync/main/notices";

import type { ITaskInfo, ITaskResult, TaskStatus } from "tasks/contracts/tasks";

function sync(
    status: TaskStatus,
    result?: ITaskResult,
    error?: string,
): ITaskInfo {
    return { id: "S1", type: "sync", status, result, error } as ITaskInfo;
}

describe("syncNotices", () => {
    test("a sync with no failure", () => {
        expect(
            syncNotices(sync("completed", { successCount: 2, failCount: 0 })),
        ).toEqual([
            { type: "success", message: "Sync completed successfully!" },
        ]);
    });

    test("each failed library, then the count", () => {
        expect(
            syncNotices(
                sync("completed", {
                    successCount: 1,
                    failCount: 2,
                    failures: [
                        { subject: "1", message: "Network down" },
                        { subject: "42", message: "Forbidden" },
                    ],
                }),
            ),
        ).toEqual([
            { type: "error", message: "Library 1 Sync Failed: Network down" },
            { type: "error", message: "Library 42 Sync Failed: Forbidden" },
            { type: "info", message: "Sync finished with 2 errors." },
        ]);
    });

    test("a sync that failed as a whole", () => {
        expect(
            syncNotices(sync("failed", undefined, "Invalid API key")),
        ).toEqual([
            {
                type: "error",
                message: "Critical Sync Failure: Invalid API key",
            },
        ]);
    });

    test("a cancelled sync, as 1.x reported an abort", () => {
        expect(syncNotices(sync("cancelled"))).toEqual([
            { type: "error", message: "Critical Sync Failure: Aborted" },
        ]);
    });

    test.each<TaskStatus>(["pending", "running"])("none while %s", (status) => {
        expect(syncNotices(sync(status))).toEqual([]);
    });
});
