/**
 * Resolving the conflict on screen: what is sent, what the user is told, and
 * that the list is loaded again when the conflict is no longer the one shown.
 */
import { describe, expect, test, vi } from "vitest";

import { choiceKey, groupConflicts } from "modules/sync/main/ui/ConflictPanel";
import { resolveConflict } from "modules/sync/main/resolve-conflict";

import type { SyncActivity } from "modules/sync/main/sync-activity";
import type { ConflictItemInfo } from "modules/sync/protocol/conflicts";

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
        log: { log: vi.fn() },
        notify: { notify: vi.fn() },
        updated: vi.fn(),
    };
    const reload = vi.fn(() => Promise.resolve());
    const run = () =>
        resolveConflict(
            sync as unknown as SyncActivity,
            entry,
            "keep-local",
            reload,
        );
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
