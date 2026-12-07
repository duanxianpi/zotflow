/** SyncData: a page's data, read again on the updates of `SyncActivity`. */
import { expect, test, vi } from "vitest";

import { SyncData } from "modules/sync/main/ui/sync-data";

import type { SyncActivity, SyncUpdate } from "modules/sync/main/sync-activity";

function setup() {
    let update = (_update: SyncUpdate) => {};
    const dispose = vi.fn();
    const sync = {
        log: { log: vi.fn() },
        onUpdate: (listener: typeof update) => {
            update = listener;
            return { dispose };
        },
    } as unknown as SyncActivity;
    const read = vi.fn<() => Promise<string>>(() => Promise.resolve("one"));
    const onRemote = vi.fn();
    const data = new SyncData(sync, { what: "it", read, onRemote });
    return {
        data,
        read,
        onRemote,
        dispose,
        update: (u: SyncUpdate) => update(u),
    };
}

const settled = () => new Promise((resolve) => setTimeout(resolve));

test("reads at once and on updates; asks Zotero only when it may have more", async () => {
    const { data, read, onRemote, update, dispose } = setup();

    const stop = data.follow();
    await settled();
    expect(data.loader.get().data).toBe("one");
    expect(onRemote.mock.calls).toEqual([["one"]]);

    read.mockResolvedValue("two");
    update({ remote: false });
    await settled();
    expect(data.loader.get().data).toBe("two");
    expect(onRemote).toHaveBeenCalledTimes(1);

    update({ remote: true });
    await settled();
    expect(onRemote.mock.calls.at(-1)).toEqual(["two"]);

    stop();
    expect(dispose).toHaveBeenCalledOnce();
});

test("a new connection that cannot be read does not show the old one's data", async () => {
    const { data, read, onRemote, update } = setup();
    data.follow();
    await settled();

    read.mockRejectedValue(new Error("no"));
    update({ remote: true, connection: true });
    expect(data.loader.get().data).toBeUndefined();
    await settled();

    expect(data.loader.get()).toMatchObject({ data: undefined, error: "no" });
    expect(onRemote).toHaveBeenCalledTimes(1);
});
