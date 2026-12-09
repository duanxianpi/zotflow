/** What the Tasks page says about a finished task. */
import { expect, test } from "vitest";

import {
    taskDuration,
    taskEnd,
    taskLine,
    taskProblems,
} from "modules/tasks/main/ui/task-text";

import type { ITaskInfo } from "modules/tasks/core/tasks";

const task = (over: Partial<ITaskInfo>) =>
    ({ status: "completed", ...over }) as ITaskInfo;

test("a sync that went well says what changed", () => {
    const done = task({
        result: { successCount: 3, failCount: 0, details: { changedItems: 1 } },
    });
    expect(taskEnd(done)).toBe("done");
    expect(taskLine(done)).toBe("1 item changed");
    expect(taskLine(task({}))).toBe("");
});

test("a part that failed or waits is not hidden", () => {
    const partly = task({
        result: {
            successCount: 1,
            failCount: 1,
            failures: [{ subject: "7", message: "timed out" }],
            warnings: [{ subject: "Lab", message: "no write permission" }],
            details: { changedItems: 5 },
        },
    });
    expect(taskEnd(partly)).toBe("partly");
    expect(taskLine(partly)).toBe("5 items changed, 1 failed, 1 warning");
    expect(taskProblems(partly)).toEqual([
        "7: timed out",
        "Lab: no write permission",
    ]);
});

test("a failed task says why, a cancelled one nothing", () => {
    const failed = task({ status: "failed", error: "No space left" });
    expect(taskEnd(failed)).toBe("failed");
    expect(taskLine(failed)).toBe("No space left");
    const cancelled = task({ status: "cancelled" });
    expect(taskEnd(cancelled)).toBe("cancelled");
    expect(taskLine(cancelled)).toBe("");
});

test.each([
    [400, "0.4 s"],
    [18_400, "18 s"],
    [59_700, "1 min 0 s"],
    [110_000, "1 min 50 s"],
])("%i ms is %s", (ms, text) => {
    expect(taskDuration(task({ startTime: 1000, endTime: 1000 + ms }))).toBe(
        text,
    );
});
