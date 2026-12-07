/** The notices of a finished sync: 1.x's, built from the task's end state. */
import { describe, test, expect } from "vitest";

import { syncNotices } from "modules/sync/main/notices";

import type {
    ITaskInfo,
    ITaskResult,
    TaskStatus,
} from "modules/tasks/core/tasks";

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

    test("libraries waiting for Zotero to allow uploads", () => {
        const warning = (n: string) => ({
            type: "warning",
            message: `Changes in ${n} wait for Zotero to allow uploads. In ZotFlow's settings, click Authorize under Zotero.`,
        });
        expect(
            syncNotices(
                sync("completed", {
                    successCount: 1,
                    failCount: 0,
                    details: { uploadsBlocked: 1 },
                }),
            ),
        ).toEqual([
            { type: "success", message: "Sync completed successfully!" },
            warning("1 library"),
        ]);
        expect(
            syncNotices(
                sync("completed", {
                    successCount: 1,
                    failCount: 1,
                    failures: [{ subject: "42", message: "Forbidden" }],
                    details: { uploadsBlocked: 2 },
                }),
            ),
        ).toEqual([
            warning("2 libraries"),
            { type: "error", message: "Library 42 Sync Failed: Forbidden" },
            { type: "info", message: "Sync finished with 1 errors." },
        ]);
    });

    test("a library that takes no changes is no plain success", () => {
        const waiting = {
            type: "warning",
            message:
                "Shared cannot be changed now, so your changes there wait. New changes from Zotero were downloaded. (403)",
        };
        const warnings = [{ subject: "Shared", message: "403" }];
        expect(
            syncNotices(
                sync("completed", { successCount: 2, failCount: 0, warnings }),
            ),
        ).toEqual([waiting]);
        expect(
            syncNotices(
                sync("completed", {
                    successCount: 1,
                    failCount: 1,
                    failures: [{ subject: "42", message: "Forbidden" }],
                    warnings,
                }),
            ),
        ).toEqual([
            waiting,
            { type: "error", message: "Library 42 Sync Failed: Forbidden" },
            { type: "info", message: "Sync finished with 1 errors." },
        ]);
    });

    test("a sync of no library is no success", () => {
        expect(
            syncNotices(sync("completed", { successCount: 0, failCount: 0 })),
        ).toEqual([
            {
                type: "info",
                message: "Nothing was synced: no library is set to sync.",
            },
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
