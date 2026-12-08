/**
 * SyncActivity: starting a sync after the held-back edits, the notices of a
 * finished sync, and the update signal the Sync and Conflicts pages follow.
 */
import { describe, test, expect, vi } from "vitest";

import { EventRouter } from "app/main/event-router";
import { GenerationTracker } from "app/main/generation";
import { PendingEdits } from "app/main/pending-edits";
import { ZotFlowError, ZotFlowErrorCode } from "common/error";
import { SyncActivity } from "modules/sync/main/sync-activity";
import { confirmDialog } from "ui-kit/confirm";

import type { App } from "obsidian";
import type { AsyncFacade } from "app/protocol/connection";
import type { ConflictsFacade, SyncFacade } from "modules/sync/protocol/rpc";
import type { ITaskInfo } from "modules/tasks/core/tasks";

vi.mock("ui-kit/confirm", () => ({ confirmDialog: vi.fn() }));

function setup({ desktop = false } = {}) {
    const order: string[] = [];
    const events = new EventRouter(new GenerationTracker(0), (_n, e) => {
        throw e;
    });
    const log = { log: vi.fn() };
    const notify = { notify: vi.fn() };
    const pendingEdits = new PendingEdits(log);
    pendingEdits.register(async () => {
        await Promise.resolve();
        order.push("flush");
    });
    const sync = {
        sync: vi.fn((libraryID?: number) => {
            order.push(`sync:${libraryID ?? "all"}`);
            return Promise.resolve("TASK0001-rest");
        }),
    } as unknown as AsyncFacade<SyncFacade>;
    const activity = new SyncActivity({
        app: {} as App,
        sync,
        conflicts: {} as AsyncFacade<ConflictsFacade>,
        onDesktopZotero: () => Promise.resolve(desktop),
        tasks: { list: () => Promise.resolve([]) },
        events,
        pendingEdits,
        log,
        notify,
    });
    const dispatchTask = (payload: ITaskInfo) =>
        events.dispatch({ name: "tasks.updated", payload, gen: null });
    return { activity, sync, events, notify, order, dispatchTask };
}

const finished = {
    id: "S1",
    type: "sync",
    status: "completed",
    result: { successCount: 1, failCount: 0 },
} as ITaskInfo;

describe("SyncActivity", () => {
    test("a sync starts once the held-back edits are written", async () => {
        const { activity, notify, order } = setup();

        await activity.start(7);

        expect(order).toEqual(["flush", "sync:7"]);
        expect(notify.notify).toHaveBeenCalledWith("success", "Sync started.");
    });

    test("a sync that cannot start says why, and no longer counts as running", async () => {
        const { activity, sync, notify } = setup();
        const start = vi.mocked(sync.sync);

        start.mockRejectedValueOnce(new Error("worker gone"));
        await activity.start();
        expect(notify.notify).toHaveBeenLastCalledWith(
            "error",
            "The sync could not start: worker gone",
        );

        start.mockRejectedValueOnce(
            new ZotFlowError(ZotFlowErrorCode.NOT_CONNECTED, "Test", "none"),
        );
        await activity.start();
        expect(notify.notify).toHaveBeenLastCalledWith(
            "error",
            "Connect to Zotero first.",
        );
        expect(activity.running.get().all).toBe(false);
    });

    test("a sync runs until its task ends, not only until it started", async () => {
        const { activity, dispatchTask } = setup();

        const starting = activity.start(7);
        expect([...activity.running.get().libraries]).toEqual([7]);
        const task = { ...finished, input: { library: "A", libraryId: 7 } };
        dispatchTask({ ...task, status: "running" });
        await starting;
        expect([...activity.running.get().libraries]).toEqual([7]);

        dispatchTask(task);
        expect([...activity.running.get().libraries]).toEqual([]);
    });

    test("a finished sync shows its notices once", () => {
        const { notify, dispatchTask } = setup();

        dispatchTask({ ...finished, status: "running" });
        dispatchTask(finished);
        dispatchTask(finished);

        expect(notify.notify).toHaveBeenCalledTimes(1);
        expect(notify.notify).toHaveBeenCalledWith(
            "success",
            "Sync completed successfully!",
        );
    });

    test("pages hear of a finished sync, changed items and a new connection", () => {
        const { activity, events, dispatchTask } = setup();
        const listener = vi.fn();
        activity.onUpdate(listener);

        dispatchTask(finished);
        events.dispatch({
            name: "sync.changed",
            payload: { libraryIDs: [1] },
            gen: null,
        });
        events.dispatch({
            name: "app.connectionChanged",
            payload: { gen: 1 },
            gen: null,
        });

        // Only the changed items say nothing about what Zotero has.
        expect(listener.mock.calls).toEqual([
            [{ remote: true }],
            [{ remote: false }],
            [{ remote: true, connection: true }],
        ]);
    });

    test("disposing it stops the notices and the updates", () => {
        const { activity, notify, dispatchTask } = setup();
        const listener = vi.fn();
        activity.onUpdate(listener);

        activity.dispose();
        dispatchTask(finished);

        expect(notify.notify).not.toHaveBeenCalled();
        expect(listener).not.toHaveBeenCalled();
    });

    test("a changed sync mode asks Zotero again, a refreshed account does not", () => {
        const { activity, events } = setup();
        const listener = vi.fn();
        activity.onUpdate(listener);

        for (const cause of ["account", "modes"] as const) {
            events.dispatch({
                name: "library.changed",
                payload: { cause },
                gen: null,
            });
        }

        expect(listener.mock.calls).toEqual([
            [{ remote: false }],
            [{ remote: true }],
        ]);
    });

    test("on desktop Zotero the user decides whether something deleted there is created again", async () => {
        const ask = vi.mocked(confirmDialog);
        const web = setup();
        expect(await web.activity.mayRecreate()).toBe(true);
        expect(ask).not.toHaveBeenCalled();

        const desktop = setup({ desktop: true });
        for (const answer of [true, false]) {
            ask.mockResolvedValueOnce(answer);
            expect(await desktop.activity.mayRecreate()).toBe(answer);
        }
        expect(ask).toHaveBeenCalledTimes(2);
    });
});
