/** RunningSyncs: what syncs now, from the tasks and the syncs being started. */
import { expect, test, vi } from "vitest";

import { RunningSyncs } from "modules/sync/main/running-syncs";

import type { ITaskInfo } from "modules/tasks/core/tasks";

function setup() {
    let tasks: ITaskInfo[] = [];
    let changed = () => {};
    const running = new RunningSyncs({
        getTasks: () => tasks,
        subscribe: (listener) => {
            changed = () => listener(tasks);
            changed();
            return () => {};
        },
    });
    const listener = vi.fn();
    running.subscribe(listener);
    const report = (...next: Partial<ITaskInfo>[]) => {
        tasks = next as ITaskInfo[];
        changed();
    };
    return { running, listener, report };
}

const one = (libraryId: number, status: ITaskInfo["status"] = "running") =>
    ({ type: "sync", status, input: { libraryId } }) as Partial<ITaskInfo>;

test("running sync tasks count, other and finished ones do not", () => {
    const { running, listener, report } = setup();

    report(one(7), one(8, "pending"), one(9, "failed"), {
        type: "test-task",
        status: "running",
    });
    expect(running.get()).toEqual({ all: false, libraries: new Set([7, 8]) });

    // Progress alone changes nothing a page shows.
    report(one(7), one(8));
    expect(listener).toHaveBeenCalledTimes(1);

    report({ type: "sync", status: "running", input: { scope: "all" } });
    expect(running.get()).toEqual({ all: true, libraries: new Set() });

    report();
    expect(running.get()).toEqual({ all: false, libraries: new Set() });
});

test("a sync counts while it is being started, also when that fails", async () => {
    const { running } = setup();
    let fail = (_error: Error) => {};
    const start = running.during(
        7,
        () => new Promise<void>((_, reject) => (fail = reject)),
    );
    expect(running.get().libraries).toEqual(new Set([7]));

    fail(new Error("no"));
    await expect(start).rejects.toThrow("no");
    expect(running.get().libraries).toEqual(new Set());
});
