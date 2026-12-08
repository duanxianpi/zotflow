/**
 * Resolving the conflict on screen: what is sent, what the user is told, and
 * that the list is loaded again when the conflict is no longer the one shown.
 */
import { describe, expect, test, vi } from "vitest";

import { choiceKey, groupConflicts } from "modules/sync/main/ui/ConflictPanel";
import { resolveConflict } from "modules/sync/main/resolve-conflict";

import type { SyncActivity } from "modules/sync/main/sync-activity";
import type {
    ConflictItemInfo,
    ConflictResolution,
} from "modules/sync/protocol/conflicts";

const entry = {
    libraryID: 1,
    key: "AAAAAAAA",
    kind: "remote-deleted",
    group: "PARENT01",
    title: "t",
} as ConflictItemInfo;

function setup(resolve: () => Promise<{ status: string }>) {
    const sync = {
        conflicts: { resolve: vi.fn(resolve) },
        mayRecreate: vi.fn(() => Promise.resolve(true)),
        log: { log: vi.fn() },
        notify: { notify: vi.fn() },
        updated: vi.fn(),
    };
    const reload = vi.fn(() => Promise.resolve());
    const run = (
        shown: ConflictItemInfo = entry,
        action: ConflictResolution = "keep-local",
    ) =>
        resolveConflict(sync as unknown as SyncActivity, shown, action, reload);
    const notices = () =>
        sync.notify.notify.mock.calls.map((c) => c[0] as string);
    return { sync, reload, run, notices };
}

describe("resolveConflict", () => {
    test("sends the conflict as shown, says so and reloads", async () => {
        const { sync, reload, run, notices } = setup(() =>
            Promise.resolve({ status: "resolved" }),
        );

        expect(await run()).toBe(true);
        expect(sync.conflicts.resolve).toHaveBeenCalledWith(
            {
                libraryID: 1,
                key: "AAAAAAAA",
                kind: "remote-deleted",
                group: "PARENT01",
            },
            "keep-local",
        );
        expect(notices()).toEqual(["success"]);
        expect(reload).toHaveBeenCalledTimes(1);
    });

    test("a changed conflict is no success: the user is told and the list reloaded", async () => {
        const { sync, reload, run, notices } = setup(() =>
            Promise.resolve({ status: "changed" }),
        );

        expect(await run()).toBe(false);
        expect(notices()).toEqual(["warning"]);
        // The tab's count too, not only the list.
        expect(sync.updated).toHaveBeenCalledTimes(1);
        expect(reload).toHaveBeenCalledTimes(1);
    });

    test("nothing is resolved when the user decides against creating it again", async () => {
        const { sync, reload, run, notices } = setup(() =>
            Promise.resolve({ status: "resolved" }),
        );
        sync.mayRecreate.mockResolvedValue(false);

        expect(await run()).toBe(false);
        expect(sync.conflicts.resolve).not.toHaveBeenCalled();
        expect(notices()).toEqual([]);
        expect(reload).not.toHaveBeenCalled();
    });

    test("only Keep Local of something deleted in Zotero creates it again", async () => {
        const { sync, run } = setup(() =>
            Promise.resolve({ status: "resolved" }),
        );

        await run(entry, "accept-remote");
        for (const kind of ["changed", "local-deleted", "refused"] as const) {
            await run({ ...entry, kind }, "keep-local");
        }

        expect(sync.mayRecreate).not.toHaveBeenCalled();
        expect(sync.conflicts.resolve).toHaveBeenCalledTimes(4);
    });

    test("a failure is reported", async () => {
        const { run, notices } = setup(() => Promise.reject(new Error("x")));

        expect(await run()).toBe(false);
        expect(notices()).toEqual(["error"]);
    });
});

test("a choice does not outlive the conflict becoming another kind", () => {
    const key = (c: Partial<ConflictItemInfo>) =>
        choiceKey(groupConflicts([{ ...entry, ...c }])[0]!);

    expect(key({ title: "renamed" })).toBe(key({}));
    expect(key({ kind: "changed", group: undefined })).not.toBe(key({}));
    expect(key({ group: "GRANDPA1" })).not.toBe(key({}));
});
