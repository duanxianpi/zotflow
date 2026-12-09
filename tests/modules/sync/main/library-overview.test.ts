/** The libraries with what a sync would do, for the whole Activity Center. */
import { expect, test, vi } from "vitest";

import { LibraryOverview } from "modules/sync/main/library-overview";

import type { SyncActivity, SyncUpdate } from "modules/sync/main/sync-activity";

const settled = () => new Promise((resolve) => setTimeout(resolve));

function setup() {
    let update = (_update: SyncUpdate) => {};
    const answers = new Map<number, (count: number | Error) => void>();
    const countRemoteChanges = vi.fn(
        (id: number) =>
            new Promise<number>((resolve, reject) => {
                answers.set(id, (count) =>
                    count instanceof Error ? reject(count) : resolve(count),
                );
            }),
    );
    const sync = {
        log: { log: vi.fn() },
        onUpdate: (listener: typeof update) => {
            update = listener;
            return { dispose: () => {} };
        },
        sync: {
            libraries: () =>
                Promise.resolve([
                    { id: 1, name: "One", mode: "bidirectional" },
                    { id: 2, name: "Two", mode: "readonly" },
                    { id: 3, name: "Three", mode: "ignored" },
                ]),
            countRemoteChanges,
        },
    } as unknown as SyncActivity;
    return {
        overview: new LibraryOverview(sync),
        countRemoteChanges,
        answer: (id: number, count: number | Error) => answers.get(id)!(count),
        update: (u: SyncUpdate) => update(u),
    };
}

test("asks Zotero about the libraries that sync, and says what it knows", async () => {
    const { overview, countRemoteChanges, answer } = setup();
    overview.follow();
    await settled();
    expect(countRemoteChanges.mock.calls).toEqual([[1], [2]]);
    expect([...overview.getPulls()]).toEqual([
        [1, "loading"],
        [2, "loading"],
    ]);

    answer(1, 12);
    answer(2, new Error("offline"));
    await settled();
    expect([...overview.getPulls()]).toEqual([
        [1, 12],
        [2, "error"],
    ]);
});

test("a change here does not ask Zotero; a finished sync does, and its answers win", async () => {
    const { overview, countRemoteChanges, answer, update } = setup();
    overview.follow();
    await settled();
    update({ remote: false });
    await settled();
    expect(countRemoteChanges).toHaveBeenCalledTimes(2);

    const late = answer;
    late(2, 5);
    await settled();
    update({ remote: true });
    await settled();
    expect(countRemoteChanges).toHaveBeenCalledTimes(4);
    expect(overview.getPulls().get(2)).toBe("loading");
    answer(1, 0);
    await settled();
    expect(overview.getPulls().get(1)).toBe(0);
});

test("forgets everything when the Activity Center closes", async () => {
    const { overview, answer } = setup();
    const stop = overview.follow();
    await settled();
    expect(overview.rows.loader.get().data).toHaveLength(3);

    stop();
    answer(1, 12);
    await settled();

    expect(overview.rows.loader.get().data).toBeUndefined();
    expect(overview.getPulls().size).toBe(0);
});
