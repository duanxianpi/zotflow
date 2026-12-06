/**
 * The background-task layer: BaseTask's lifecycle and TaskManager's
 * registration, cancellation and deduplication by scope.
 *
 * This is where "I pressed cancel and nothing happened" and "the sync ran
 * twice" come from, so the tests are about state transitions and bookkeeping
 * rather than the work the tasks do: the modules' tasks have their own
 * suites.
 */
import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { BaseTask, TaskManager } from "modules/tasks/worker";
import { createFakeLog } from "../../sync/fakes/log";

import type { FakeLog } from "../../sync/fakes/log";
import type { ITaskInfo } from "modules/tasks/contracts/tasks";

let host: FakeLog;
let manager: TaskManager;
let updates: ITaskInfo[];

beforeEach(() => {
    host = createFakeLog();
    updates = [];
    manager = new TaskManager((info) => updates.push(info), host.log);
});

afterEach(() => vi.restoreAllMocks());

/** Minimal task whose body the test controls. */
class ProbeTask extends BaseTask {
    public ran = false;

    constructor(
        log: FakeLog,
        private body: (
            signal: AbortSignal,
            task: ProbeTask,
        ) => Promise<void> = () => Promise.resolve(),
        id?: string,
    ) {
        super("test-task", log.log, id);
        this.displayText = "Probe";
    }

    protected async run(signal: AbortSignal): Promise<void> {
        this.ran = true;
        await this.body(signal, this);
    }

    /** Expose the protected reporter so tests can drive progress. */
    public report(completed: number, total: number, message: string) {
        this.reportProgress(completed, total, message);
    }

    public setResult(successCount: number, failCount: number) {
        this.result = { successCount, failCount };
    }

    /** Expose the protected log. */
    public say(message: string) {
        this.log("warn", message);
    }
}

/** A promise plus its resolvers, for holding a task open. */
function deferred<T = void>() {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

/** Updates the manager reported for a given task id. */
const updatesFor = (taskId: string): ITaskInfo[] =>
    updates.filter((u) => u.id === taskId);

describe("task lifecycle", () => {
    test("a task runs to completion and reports it", async () => {
        const task = new ProbeTask(host);

        await task.execute(new AbortController().signal);

        expect(task.ran).toBe(true);
        const info = task.getInfo();
        expect(info.status).toBe("completed");
        expect(info.progress.message).toBe("Completed");
        expect(info.startTime).toBeDefined();
        expect(info.endTime).toBeDefined();
        expect(info.canCancel).toBe(false);
    });

    test("progress is filled in on completion so the bar does not hang", async () => {
        const task = new ProbeTask(host, (_s, t) => {
            t.report(3, 10, "working");
            return Promise.resolve();
        });

        await task.execute(new AbortController().signal);

        const { completed, total } = task.getInfo().progress;
        expect(completed).toBe(total);
        expect(total).toBe(10);
    });

    test("a thrown error lands as failed, with the message kept", async () => {
        const task = new ProbeTask(host, () =>
            Promise.reject(new Error("disk full")),
        );

        await task.execute(new AbortController().signal);

        const info = task.getInfo();
        expect(info.status).toBe("failed");
        expect(info.error).toBe("disk full");
        expect(info.progress.message).toBe("Failed: disk full");
        expect(info.displayText).toBe("Probe — Failed");
    });

    test("a non-Error rejection is still readable", async () => {
        const task = new ProbeTask(host, () =>
            // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a non-Error rejection is exactly what this pins
            Promise.reject("just a string"),
        );

        await task.execute(new AbortController().signal);

        expect(task.getInfo().error).toBe("just a string");
    });

    test("an already-aborted signal cancels before the body runs", async () => {
        const controller = new AbortController();
        controller.abort();
        const task = new ProbeTask(host);

        await task.execute(controller.signal);

        expect(task.ran).toBe(false);
        expect(task.getInfo().status).toBe("cancelled");
        expect(task.getInfo().displayText).toBe("Probe — Cancelled");
    });

    test("aborting mid-run cancels rather than fails", async () => {
        // The distinction matters: a cancelled task is the user's doing and
        // must not surface as an error.
        const controller = new AbortController();
        const task = new ProbeTask(
            host,
            (signal) =>
                new Promise((_res, rej) => {
                    signal.addEventListener("abort", () =>
                        rej(new Error("Aborted")),
                    );
                }),
        );

        const running = task.execute(controller.signal);
        controller.abort();
        await running;

        expect(task.getInfo().status).toBe("cancelled");
        expect(task.getInfo().error).toBeUndefined();
    });

    test("a body that throws Aborted counts as cancelled even without a signal", async () => {
        const task = new ProbeTask(host, () =>
            Promise.reject(new Error("Aborted")),
        );

        await task.execute(new AbortController().signal);

        expect(task.getInfo().status).toBe("cancelled");
    });

    test("a pending task advertises itself as cancellable", () => {
        const task = new ProbeTask(host);
        const info = task.getInfo();
        expect(info.status).toBe("pending");
        expect(info.canCancel).toBe(true);
        expect(info.startTime).toBeUndefined();
    });

    test("every state change is emitted to the subscriber", async () => {
        const seen: string[] = [];
        const task = new ProbeTask(host, (_s, t) => {
            t.report(1, 2, "half");
            return Promise.resolve();
        });
        task.onUpdate = (info) => seen.push(info.status);

        await task.execute(new AbortController().signal);

        // running (start), running (progress), completed (finish)
        expect(seen).toEqual(["running", "running", "completed"]);
    });

    test("a custom id is honoured, otherwise one is generated", () => {
        expect(new ProbeTask(host, undefined, "fixed-id").id).toBe("fixed-id");

        const a = new ProbeTask(host).id;
        const b = new ProbeTask(host).id;
        expect(a).not.toBe(b);
        expect(a).toHaveLength(36); // uuid v4
    });

    test("log() goes to the task's log", () => {
        new ProbeTask(host).say("careful");
        expect(host.logsAt("warn")[0]).toMatchObject({ message: "careful" });
    });
});

describe("registration", () => {
    test("registering pushes an initial snapshot and wires later updates", async () => {
        const task = new ProbeTask(host, (_s, t) => {
            t.report(1, 1, "done bit");
            return Promise.resolve();
        });

        manager.registerTask(task);
        expect(updatesFor(task.id).map((i) => i.status)).toEqual(["pending"]);

        await task.execute(new AbortController().signal);
        expect(updatesFor(task.id).map((i) => i.status)).toEqual([
            "pending",
            "running",
            "running",
            "completed",
        ]);
    });

    test("getTasks reports every registered task", () => {
        const a = new ProbeTask(host, undefined, "a");
        const b = new ProbeTask(host, undefined, "b");
        manager.registerTask(a);
        manager.registerTask(b);

        expect(manager.getTasks().map((t) => t.id)).toEqual(["a", "b"]);
    });

    test("history is bounded so a long session does not grow without limit", () => {
        for (let i = 0; i < 60; i++) {
            manager.registerTask(new ProbeTask(host, undefined, `task-${i}`));
        }

        const ids = manager.getTasks().map((t) => t.id);
        expect(ids.length).toBeLessThanOrEqual(51);
        // The oldest are the ones dropped.
        expect(ids).not.toContain("task-0");
        expect(ids).toContain("task-59");
    });
});

describe("starting and cancelling", () => {
    test("startTask registers, runs, and hands back the id", async () => {
        const gate = deferred();
        const task = new ProbeTask(host, () => gate.promise);

        const id = manager.startTask(task);
        expect(id).toBe(task.id);
        expect(manager.getTasks().map((t) => t.id)).toContain(id);

        gate.resolve();
        await vi.waitFor(() => expect(task.getInfo().status).toBe("completed"));
    });

    test("cancelTask aborts the signal the task is watching", async () => {
        const observed = deferred<boolean>();
        const task = new ProbeTask(host, (signal) => {
            signal.addEventListener("abort", () => observed.resolve(true));
            return new Promise((_res, rej) =>
                signal.addEventListener("abort", () =>
                    rej(new Error("Aborted")),
                ),
            );
        });

        manager.startTask(task);
        manager.cancelTask(task.id);

        expect(await observed.promise).toBe(true);
        await vi.waitFor(() => expect(task.getInfo().status).toBe("cancelled"));
    });

    test("cancelling an unknown id is a no-op", () => {
        expect(() => manager.cancelTask("never-existed")).not.toThrow();
    });

    test("cancelling a finished task does not disturb its result", async () => {
        const task = new ProbeTask(host);
        manager.startTask(task);
        await vi.waitFor(() => expect(task.getInfo().status).toBe("completed"));

        // The controller is dropped once the task settles.
        manager.cancelTask(task.id);
        expect(task.getInfo().status).toBe("completed");
    });

    test("two tasks run independently", async () => {
        const gateA = deferred();
        const a = new ProbeTask(host, () => gateA.promise, "a");
        const b = new ProbeTask(host, undefined, "b");

        manager.startTask(a);
        manager.startTask(b);

        await vi.waitFor(() => expect(b.getInfo().status).toBe("completed"));
        expect(a.getInfo().status).toBe("running");

        gateA.resolve();
        await vi.waitFor(() => expect(a.getInfo().status).toBe("completed"));
    });

    test("cancelling one task leaves the other alone", async () => {
        const gate = deferred();
        const victim = new ProbeTask(
            host,
            (signal) =>
                new Promise((_res, rej) =>
                    signal.addEventListener("abort", () =>
                        rej(new Error("Aborted")),
                    ),
                ),
            "victim",
        );
        const bystander = new ProbeTask(host, () => gate.promise, "bystander");

        manager.startTask(victim);
        manager.startTask(bystander);
        manager.cancelTask("victim");

        await vi.waitFor(() =>
            expect(victim.getInfo().status).toBe("cancelled"),
        );
        expect(bystander.getInfo().status).toBe("running");
        gate.resolve();
    });
});

describe("one task per scope", () => {
    test("a second start in a running scope reuses the task", () => {
        const gate = deferred();
        let built = 0;
        const make = () => {
            built++;
            return new ProbeTask(host, () => gate.promise);
        };

        const first = manager.startOnce("Sync", make);
        const second = manager.startOnce("Sync", make);

        expect(second).toBe(first);
        expect(built).toBe(1);
        expect(
            host
                .logsAt("info")
                .some((l) => /already in progress/.test(l.message)),
        ).toBe(true);
        gate.resolve();
    });

    test("different scopes run in parallel", async () => {
        const gate = deferred();
        const a = new ProbeTask(host, () => gate.promise);
        const b = new ProbeTask(host, () => gate.promise);

        expect(manager.startOnce("one", () => a)).not.toBe(
            manager.startOnce("two", () => b),
        );
        await vi.waitFor(() => expect([a.ran, b.ran]).toEqual([true, true]));
        gate.resolve();
    });

    test("the scope is released once the task settles", async () => {
        const first = manager.startOnce("Sync", () => new ProbeTask(host));
        await vi.waitFor(() =>
            expect(manager.getTasks().find((t) => t.id === first)!.status).toBe(
                "completed",
            ),
        );

        expect(manager.startOnce("Sync", () => new ProbeTask(host))).not.toBe(
            first,
        );
    });

    test("a failed task still releases its scope", async () => {
        const first = manager.startOnce(
            "Sync",
            () =>
                new ProbeTask(host, () =>
                    Promise.reject(new Error("network down")),
                ),
        );
        await vi.waitFor(() =>
            expect(manager.getTasks().find((t) => t.id === first)!.status).toBe(
                "failed",
            ),
        );

        expect(manager.startOnce("Sync", () => new ProbeTask(host))).not.toBe(
            first,
        );
    });

    test("cancelAll cancels every running task", async () => {
        const hold = (signal: AbortSignal) =>
            new Promise<void>((_res, rej) =>
                signal.addEventListener("abort", () =>
                    rej(new Error("Aborted")),
                ),
            );
        const a = new ProbeTask(host, hold);
        const b = new ProbeTask(host, hold);
        manager.startTask(a);
        manager.startTask(b);

        manager.cancelAll();

        await vi.waitFor(() =>
            expect([a.getInfo().status, b.getInfo().status]).toEqual([
                "cancelled",
                "cancelled",
            ]),
        );
    });
});
