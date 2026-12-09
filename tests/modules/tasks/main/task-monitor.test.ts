/**
 * TaskMonitor — the connection's tasks for the Tasks page — and
 * onTaskFinished, the once-per-task signal of a task reaching its end.
 */
import { describe, test, expect, vi } from "vitest";

import { EventRouter } from "app/main/event-router";
import { GenerationTracker } from "app/main/generation";
import { ZotFlowError, ZotFlowErrorCode } from "common/error";
import { onTaskFinished, TaskMonitor } from "modules/tasks/main/task-monitor";

import type { ITaskInfo, TaskStatus, TaskType } from "modules/tasks/core/tasks";

function task(
    id: string,
    status: TaskStatus,
    type: TaskType = "sync",
    createdTime = 0,
): ITaskInfo {
    return { id, type, status, createdTime } as ITaskInfo;
}

const log = { log: vi.fn() };

function router() {
    const events = new EventRouter(new GenerationTracker(0), (_n, e) => {
        throw e;
    });
    return {
        events,
        updated: (t: ITaskInfo) =>
            events.dispatch({ name: "tasks.updated", payload: t, gen: null }),
        connectionChanged: () =>
            events.dispatch({
                name: "app.connectionChanged",
                payload: { gen: 0 },
                gen: null,
            }),
    };
}

/** A promise and its resolver. */
function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
}

describe("onTaskFinished", () => {
    test("fires once when a task of the type reaches a terminal state", () => {
        const { events, updated } = router();
        const finished = vi.fn();
        onTaskFinished(events, "sync", finished);

        updated(task("S1", "pending"));
        updated(task("S1", "running"));
        updated(task("S1", "completed"));
        // A repeated report of the same end is not a new finish.
        updated(task("S1", "completed"));

        expect(finished).toHaveBeenCalledTimes(1);
        expect(finished).toHaveBeenCalledWith(task("S1", "completed"));
    });

    test.each<TaskStatus>(["failed", "cancelled"])(
        "fires for a task that ends %s",
        (status) => {
            const { events, updated } = router();
            const finished = vi.fn();
            onTaskFinished(events, "sync", finished);

            updated(task("S1", status));

            expect(finished).toHaveBeenCalledWith(task("S1", status));
        },
    );

    test("other task types never fire it", () => {
        const { events, updated } = router();
        const finished = vi.fn();
        onTaskFinished(events, "sync", finished);

        updated(task("B1", "completed", "batch-create-notes"));

        expect(finished).not.toHaveBeenCalled();
    });

    test("disposing it stops it", () => {
        const { events, updated } = router();
        const finished = vi.fn();
        onTaskFinished(events, "sync", finished).dispose();

        updated(task("S1", "completed"));

        expect(finished).not.toHaveBeenCalled();
    });
});

describe("TaskMonitor", () => {
    test("starts from the worker's list, newest first", async () => {
        const { events } = router();
        const monitor = new TaskMonitor({
            events,
            list: () =>
                Promise.resolve([
                    task("OLD", "completed", "sync", 1),
                    task("NEW", "running", "sync", 2),
                ]),
            log,
        });
        await monitor.reload();

        expect(monitor.getTasks().map((t) => t.id)).toEqual(["NEW", "OLD"]);
    });

    test("subscribe replays the current list, then follows updates", async () => {
        const { events, updated } = router();
        const monitor = new TaskMonitor({
            events,
            list: () => Promise.resolve([task("S1", "running")]),
            log,
        });
        await monitor.reload();

        const listener = vi.fn();
        monitor.subscribe(listener);
        expect(listener).toHaveBeenLastCalledWith([task("S1", "running")]);

        updated(task("S1", "completed"));
        expect(listener).toHaveBeenLastCalledWith([task("S1", "completed")]);
    });

    test("a late report of a finished task running is ignored", async () => {
        const { events, updated } = router();
        const monitor = new TaskMonitor({
            events,
            list: () => Promise.resolve([]),
            log,
        });
        await monitor.reload();

        updated(task("S1", "completed"));
        updated(task("S1", "running"));

        expect(monitor.getTasks()).toEqual([task("S1", "completed")]);
    });

    test("a new connection replaces the list with its own", async () => {
        const { events, connectionChanged } = router();
        let tasks = [task("A", "completed")];
        const monitor = new TaskMonitor({
            events,
            list: () => Promise.resolve(tasks),
            log,
        });
        await monitor.reload();

        tasks = [task("B", "running")];
        connectionChanged();
        await vi.waitFor(() =>
            expect(monitor.getTasks().map((t) => t.id)).toEqual(["B"]),
        );
    });

    test.each([
        ZotFlowErrorCode.NOT_CONNECTED,
        ZotFlowErrorCode.STALE_CONNECTION,
    ])("%s means no tasks, and is nothing to log", async (code) => {
        const { events } = router();
        const log = { log: vi.fn() };
        const monitor = new TaskMonitor({
            events,
            list: () => Promise.reject(new ZotFlowError(code, "Test", "")),
            log,
        });
        await monitor.reload();

        expect(monitor.getTasks()).toEqual([]);
        expect(log.log).not.toHaveBeenCalled();
    });

    test("any other failure to read the list is logged, once", async () => {
        const { events } = router();
        const log = { log: vi.fn() };
        const error = new Error("broken");
        const monitor = new TaskMonitor({
            events,
            list: () => Promise.reject(error),
            log,
        });
        // The constructor's read is out; this one replaces it.
        await monitor.reload();

        expect(monitor.getTasks()).toEqual([]);
        expect(log.log.mock.calls).toEqual([
            ["warn", "Could not read the tasks", "Tasks", error],
        ]);
    });

    test("an update that arrives while the list is read is kept", async () => {
        const { events, updated } = router();
        const listed = deferred<ITaskInfo[]>();
        const monitor = new TaskMonitor({
            events,
            list: () => listed.promise,
            log,
        });

        updated(task("S1", "completed"));
        listed.resolve([task("S1", "running")]);
        await monitor.reload();

        expect(monitor.getTasks()).toEqual([task("S1", "completed")]);
    });

    test("an older read that ends last does not win", async () => {
        const { events } = router();
        const first = deferred<ITaskInfo[]>();
        const second = deferred<ITaskInfo[]>();
        const reads = [first.promise, second.promise];
        const monitor = new TaskMonitor({
            events,
            list: () => reads.shift() ?? Promise.resolve([]),
            log,
        });
        // The constructor's read is `first`.
        const newer = monitor.reload();
        second.resolve([task("NEW", "running")]);
        await newer;
        first.resolve([task("OLD", "running")]);
        await Promise.resolve();
        await Promise.resolve();

        expect(monitor.getTasks().map((t) => t.id)).toEqual(["NEW"]);
    });

    test("disposing it stops the updates", async () => {
        const { events, updated } = router();
        const monitor = new TaskMonitor({
            events,
            list: () => Promise.resolve([]),
            log,
        });
        await monitor.reload();
        const listener = vi.fn();
        monitor.subscribe(listener);
        listener.mockClear();
        monitor.dispose();

        updated(task("S1", "running"));

        expect(listener).not.toHaveBeenCalled();
    });
});
