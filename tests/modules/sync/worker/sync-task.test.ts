/**
 * The sync task and the sync layer around it: what the Activity Center
 * shows of a sync, what runs after one, and the facade's bookkeeping
 * (one sync per scope, the account first, `sync.changed`).
 */
import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { TaskManager } from "modules/tasks/worker";
import { Listeners } from "common/listeners";
import {
    createSyncLayer,
    noteBearingItems,
    SyncTask,
} from "modules/sync/worker";
import { createLibraryLayer, SyncModes } from "modules/library/worker";
import { LocalBackend, WebBackend } from "modules/backend/worker";
import { ZoteroWebApi } from "modules/backend/worker";
import { db, resetDb, seedItem, seedLibrary } from "../fakes/db";
import { createFakeLog } from "../fakes/log";
import { API_KEY, USER_ID } from "../fakes/sync-harness";
import { createFakeZoteroServer } from "../fakes/zotero-server";

import type { FakeLog } from "../fakes/log";
import type { FakeZoteroServer } from "../fakes/zotero-server";
import type { ItemIdentifier, SyncResult } from "modules/sync/core/sync";
import type { AfterSync, SyncEngine } from "modules/sync/worker";
import type { ITaskInfo } from "modules/tasks/core/tasks";

const LIB = 1;

let host: FakeLog;

beforeEach(async () => {
    await resetDb();
    host = createFakeLog();
});

afterEach(() => vi.restoreAllMocks());

const result = (over: Partial<SyncResult> = {}): SyncResult => ({
    successCount: 2,
    failCount: 0,
    failures: [],
    changedItems: [],
    syncedLibraryIDs: [LIB],
    uploadsBlocked: [],
    uploadsRefused: [],
    ...over,
});

/** An engine whose `startSync` the test writes. */
function fakeEngine(
    startSync: (
        signal?: AbortSignal,
        onProgress?: (c: number, t: number, m: string) => void,
        libraryId?: number,
    ) => Promise<SyncResult>,
): SyncEngine {
    return { startSync } as unknown as SyncEngine;
}

function syncTask(
    engine: SyncEngine,
    options: {
        libraryId?: number;
        afterSync?: Listeners<AfterSync>;
        beforeSync?: (signal: AbortSignal) => Promise<void>;
    } = {},
) {
    return new SyncTask(
        host.log,
        db,
        engine,
        options.afterSync ??
            new Listeners<AfterSync>((message) => host.log("error", message)),
        options.libraryId,
        options.beforeSync,
    );
}

describe("sync task reporting", () => {
    test("a library-scoped sync names the library once it is known", async () => {
        await seedLibrary({ id: LIB, type: "user", name: "My Library" });
        const task = syncTask(
            fakeEngine(() => Promise.resolve(result())),
            { libraryId: LIB },
        );
        // The Sync page shows what syncs from the first report on.
        expect(task.getInfo().input).toMatchObject({ libraryId: LIB });

        await task.execute(new AbortController().signal);

        expect(task.getInfo().input).toEqual({
            library: "My Library",
            libraryId: LIB,
        });
    });

    test("an unknown library falls back to its id", async () => {
        const task = syncTask(
            fakeEngine(() => Promise.resolve(result())),
            { libraryId: 99 },
        );

        await task.execute(new AbortController().signal);

        expect(task.getInfo().input).toEqual({ library: "99", libraryId: 99 });
    });

    test("a full sync records the scope instead", async () => {
        const task = syncTask(fakeEngine(() => Promise.resolve(result())));

        await task.execute(new AbortController().signal);

        expect(task.getInfo().input).toEqual({ scope: "all" });
    });

    test("the result summarises libraries and changed items", async () => {
        const task = syncTask(
            fakeEngine(() =>
                Promise.resolve(
                    result({
                        successCount: 2,
                        failCount: 1,
                        failures: [
                            {
                                libraryID: 42,
                                name: "Group",
                                message: "Forbidden",
                            },
                        ],
                        changedItems: [
                            { libraryID: LIB, itemKey: "A" },
                            { libraryID: LIB, itemKey: "B" },
                        ],
                        uploadsRefused: [
                            {
                                libraryID: 7,
                                name: "Read-only group",
                                message: "403",
                            },
                        ],
                    }),
                ),
            ),
        );

        await task.execute(new AbortController().signal);

        expect(task.getInfo().result).toEqual({
            successCount: 2,
            failCount: 1,
            failures: [{ subject: "42", message: "Forbidden" }],
            warnings: [{ subject: "Read-only group", message: "403" }],
            details: {
                libraries: 3,
                synced: 2,
                failed: 1,
                changedItems: 2,
                uploadsBlocked: 0,
                uploadsRefused: 1,
            },
        });
    });

    test("the terminal text reports the count, and flags failures", async () => {
        const ok = syncTask(fakeEngine(() => Promise.resolve(result())));
        await ok.execute(new AbortController().signal);
        expect(ok.getInfo().displayText).toBe("Synced 2 libraries");

        const partial = syncTask(
            fakeEngine(() =>
                Promise.resolve(result({ successCount: 1, failCount: 2 })),
            ),
        );
        await partial.execute(new AbortController().signal);
        expect(partial.getInfo().displayText).toBe(
            "Synced 1 libraries (2 failed)",
        );

        const failed = syncTask(
            fakeEngine(() => Promise.reject(new Error("boom"))),
        );
        await failed.execute(new AbortController().signal);
        expect(failed.getInfo().displayText).toBe("Sync — Failed");

        const controller = new AbortController();
        controller.abort();
        const cancelled = syncTask(fakeEngine(() => Promise.resolve(result())));
        await cancelled.execute(controller.signal);
        expect(cancelled.getInfo().displayText).toBe("Sync — Cancelled");
    });

    test("progress from the engine is forwarded", async () => {
        const task = syncTask(
            fakeEngine((_signal, onProgress) => {
                onProgress?.(1, 2, "halfway");
                return Promise.resolve(result());
            }),
        );
        const seen: string[] = [];
        task.onUpdate = (i) => seen.push(i.progress.message);

        await task.execute(new AbortController().signal);

        expect(seen).toContain("halfway");
    });

    test("beforeSync runs first, and its failure fails the task", async () => {
        const order: string[] = [];
        const engine = fakeEngine(() => {
            order.push("sync");
            return Promise.resolve(result());
        });
        await syncTask(engine, {
            beforeSync: () => {
                order.push("before");
                return Promise.resolve();
            },
        }).execute(new AbortController().signal);
        expect(order).toEqual(["before", "sync"]);

        const failing = syncTask(engine, {
            beforeSync: () => Promise.reject(new Error("no account")),
        });
        await failing.execute(new AbortController().signal);
        expect(failing.getInfo()).toMatchObject({
            status: "failed",
            error: "no account",
        });
        expect(order).toEqual(["before", "sync"]);
    });
});

describe("after a sync", () => {
    function listen() {
        const seen: AfterSync[] = [];
        const afterSync = new Listeners<AfterSync>((message) =>
            host.log("error", message),
        );
        afterSync.add((event) => {
            seen.push(event);
        });
        return { afterSync, seen };
    }

    test("listeners get the result and the note-bearing items", async () => {
        await seedItem({ libraryID: LIB, key: "PARENT01" });
        await seedItem({
            libraryID: LIB,
            key: "NOTE0001",
            itemType: "note",
            parentItem: "PARENT01",
        });
        const { afterSync, seen } = listen();
        const changed: ItemIdentifier[] = [
            { libraryID: LIB, itemKey: "NOTE0001" },
        ];

        await syncTask(
            fakeEngine(() =>
                Promise.resolve(result({ changedItems: changed })),
            ),
            {
                afterSync,
            },
        ).execute(new AbortController().signal);

        expect(seen).toHaveLength(1);
        expect(seen[0]!.result.changedItems).toEqual(changed);
        expect(seen[0]!.noteBearingItems).toEqual([
            { libraryID: LIB, itemKey: "PARENT01" },
        ]);
    });

    test("a cancelled sync tells no one", async () => {
        const { afterSync, seen } = listen();
        const controller = new AbortController();

        await syncTask(
            fakeEngine(() => {
                controller.abort();
                return Promise.resolve(result());
            }),
            { afterSync },
        ).execute(controller.signal);

        expect(seen).toEqual([]);
    });

    test("a failing listener never fails the sync", async () => {
        const { afterSync, seen } = listen();
        afterSync.add(() => Promise.reject(new Error("purge failed")));
        const task = syncTask(
            fakeEngine(() => Promise.resolve(result())),
            { afterSync },
        );

        await task.execute(new AbortController().signal);

        expect(task.getInfo().status).toBe("completed");
        expect(seen).toHaveLength(1);
        expect(
            host.logsAt("error").some((l) => /purge failed/.test(l.message)),
        ).toBe(true);
    });
});

/**
 * The top-level items a source note shows, from what a sync changed
 * (1.x: the post-sync source-note refresh).
 */
describe("note-bearing items", () => {
    /** As 1.x's refresh spawned: one batch, or none for nothing. */
    async function runWith(changed: ItemIdentifier[]) {
        const items = await noteBearingItems(db, changed);
        return items.length > 0 ? [{ items }] : [];
    }

    test("a changed annotation refreshes its top-level item", async () => {
        // Annotations do not bump the parent's version, so without this the
        // source note would never be re-rendered.
        await seedItem({ libraryID: LIB, key: "PARENT01" });
        await seedItem({
            libraryID: LIB,
            key: "ATTACH01",
            itemType: "attachment",
            parentItem: "PARENT01",
        });
        await seedItem({
            libraryID: LIB,
            key: "ANNOTAT1",
            itemType: "annotation",
            parentItem: "ATTACH01",
        });

        const calls = await runWith([{ libraryID: LIB, itemKey: "ANNOTAT1" }]);

        expect(calls).toEqual([
            { items: [{ libraryID: LIB, itemKey: "PARENT01" }] },
        ]);
    });

    test("several children of one item collapse to a single refresh", async () => {
        await seedItem({ libraryID: LIB, key: "PARENT01" });
        await seedItem({
            libraryID: LIB,
            key: "NOTE0001",
            itemType: "note",
            parentItem: "PARENT01",
        });
        await seedItem({
            libraryID: LIB,
            key: "ATTACH01",
            itemType: "attachment",
            parentItem: "PARENT01",
        });

        const calls = await runWith([
            { libraryID: LIB, itemKey: "NOTE0001" },
            { libraryID: LIB, itemKey: "ATTACH01" },
            { libraryID: LIB, itemKey: "PARENT01" },
        ]);

        expect(calls[0]!.items).toEqual([
            { libraryID: LIB, itemKey: "PARENT01" },
        ]);
    });

    test("a trashed top-level item is not refreshed", async () => {
        await seedItem({ libraryID: LIB, key: "TRASHED1", trashed: 1 });

        expect(
            await runWith([{ libraryID: LIB, itemKey: "TRASHED1" }]),
        ).toEqual([]);
    });

    test("a trashed child still refreshes its live top-level item", async () => {
        await seedItem({ libraryID: LIB, key: "PARENT01" });
        await seedItem({
            libraryID: LIB,
            key: "TRASHATT",
            itemType: "attachment",
            parentItem: "PARENT01",
            trashed: 1,
        });

        expect(
            await runWith([{ libraryID: LIB, itemKey: "TRASHATT" }]),
        ).toEqual([{ items: [{ libraryID: LIB, itemKey: "PARENT01" }] }]);
    });

    test("an orphaned child is dropped rather than refreshed", async () => {
        await seedItem({
            libraryID: LIB,
            key: "ORPHANAN",
            itemType: "annotation",
            parentItem: "GONEATT0",
        });

        expect(
            await runWith([{ libraryID: LIB, itemKey: "ORPHANAN" }]),
        ).toEqual([]);
    });

    test("a standalone attachment is not itself a note-bearing item", async () => {
        // It is a child type with nowhere to walk up to, so the walk ends on
        // the attachment itself. Refreshing it would ask for a source note
        // that cannot exist.
        await seedItem({
            libraryID: LIB,
            key: "LONEATT0",
            itemType: "attachment",
            parentItem: "",
        });

        expect(
            await runWith([{ libraryID: LIB, itemKey: "LONEATT0" }]),
        ).toEqual([]);
    });

    test("a chain deeper than the depth bound is abandoned", async () => {
        // Six nested child types: the walk stops at MAX_DEPTH still holding a
        // child, which is dropped rather than refreshed.
        for (let i = 0; i < 7; i++) {
            await seedItem({
                libraryID: LIB,
                key: `CHAIN00${i}`,
                itemType: "attachment",
                parentItem: i === 6 ? "" : `CHAIN00${i + 1}`,
            });
        }

        expect(
            await runWith([{ libraryID: LIB, itemKey: "CHAIN000" }]),
        ).toEqual([]);
    });

    test("an item that is no longer in the DB is skipped", async () => {
        expect(
            await runWith([{ libraryID: LIB, itemKey: "MISSING1" }]),
        ).toEqual([]);
    });

    test("nothing changed means no refresh task", async () => {
        expect(await runWith([])).toEqual([]);
    });
});

describe("the sync layer", () => {
    const ROW = "web";
    let server: FakeZoteroServer;
    let updates: ITaskInfo[];
    let changed: number[][];

    beforeEach(() => {
        server = createFakeZoteroServer({
            apiKey: API_KEY,
            userID: USER_ID,
            joinedGroups: [777],
        });
        server.install();
        updates = [];
        changed = [];
    });

    afterEach(() => server.restore());

    function layer(
        modes: Record<
            string,
            "bidirectional" | "readonly" | "ignored"
        > | null = {
            [USER_ID]: "bidirectional",
        },
    ) {
        const web = new ZoteroWebApi(API_KEY);
        const sleep = () => Promise.resolve();
        const tasks = new TaskManager((info) => updates.push(info), host.log);
        const syncModes = new SyncModes();
        if (modes !== null) syncModes.set(modes);
        const backend = new WebBackend({
            client: () => web.client,
            log: host.log,
            sleep,
        });
        const { libraries } = createLibraryLayer({
            store: db,
            backend,
            accountRow: ROW,
            modes: syncModes,
            changed: () => {},
        });
        const sync = createSyncLayer({
            store: db,
            backend,
            libraries,
            tasks,
            log: host.log,
            changed: (ids) => changed.push(ids),
        });
        return { sync, tasks, syncModes };
    }

    const finished = async (tasks: TaskManager, id: string) => {
        await vi.waitFor(() => {
            const status = tasks.getTasks().find((t) => t.id === id)?.status;
            expect(status === "completed" || status === "failed").toBe(true);
        });
        return tasks.getTasks().find((t) => t.id === id)!;
    };

    test("a sync stores the account first", async () => {
        const { sync, tasks } = layer();
        server.library(USER_ID).addItem({ key: "AAAAAAAA" });

        const info = await finished(tasks, sync.sync.sync());

        expect(info.status).toBe("completed");
        expect(await db.keys.get(ROW)).toMatchObject({
            userID: USER_ID,
            joinedGroups: [777],
        });
        expect((await db.libraries.toArray()).map((l) => l.id).sort()).toEqual([
            USER_ID,
            777,
        ]);
        expect(await db.items.count()).toBe(1);
        expect(server.requestsFor("/keys/current")).toHaveLength(1);
    });

    test("every sync takes the account as it is then (A7)", async () => {
        const { sync, tasks } = layer({});
        await finished(tasks, sync.sync.sync());
        server.library(888, "group").addItem({ key: "NEWGROUP" });

        // Joined one, left one, and renamed.
        server.account.groups = [888];
        server.account.groupNames.set(888, "Joined");
        server.clearRequests();
        await finished(tasks, sync.sync.sync());

        const names = async () =>
            (await sync.sync.libraries()).map((r) => [r.id, r.name, r.mode]);
        expect(await names()).toEqual([
            [USER_ID, "My Library", "bidirectional"],
            [888, "Joined", "bidirectional"],
        ]);
        expect(await db.items.get([888, "NEWGROUP"])).toBeDefined();
        expect(server.requestsFor("/groups/777")).toEqual([]);

        // The name and the key's access change too.
        server.account.groupNames.set(888, "Renamed");
        server.account.access = {
            user: { library: true, files: true, notes: true, write: true },
            groups: { all: { library: true, write: false } },
        };
        await finished(tasks, sync.sync.sync());
        expect(await names()).toEqual([
            [USER_ID, "My Library", "bidirectional"],
            [888, "Renamed", "readonly"],
        ]);
    });

    test("a Zotero that signs in later keeps library 0 (B12)", async () => {
        server.restore();
        server = createFakeZoteroServer({
            flavor: "local",
            serverID: "FAKESERVER01",
            apiKey: API_KEY,
            userID: USER_ID,
        });
        server.install();
        server.account.userID = 0;
        const tasks = new TaskManager((info) => updates.push(info), host.log);
        const syncModes = new SyncModes();
        syncModes.set({});
        const backend = new LocalBackend({
            fetch: (url, init) => globalThis.fetch(url, init),
            serverID: "FAKESERVER01",
            apiKey: () => API_KEY,
            log: host.log,
        });
        const { libraries } = createLibraryLayer({
            store: db,
            backend,
            accountRow: "local",
            modes: syncModes,
            changed: () => {},
        });
        const { sync } = createSyncLayer({
            store: db,
            backend,
            libraries,
            tasks,
            log: host.log,
            changed: () => {},
        });
        server.library(USER_ID).addItem({ key: "AAAAAAAA" });
        await finished(tasks, sync.sync());
        expect(await db.items.get([0, "AAAAAAAA"])).toBeDefined();

        server.account.userID = USER_ID;
        server.library(USER_ID).addItem({ key: "BBBBBBBB" });
        await finished(tasks, sync.sync());

        expect((await sync.libraries()).map((r) => r.id)).toEqual([0]);
        expect(
            (await db.items.toArray()).map((i) => [i.libraryID, i.key]),
        ).toEqual([
            [0, "AAAAAAAA"],
            [0, "BBBBBBBB"],
        ]);
    });

    test("a sync of a group the account left does nothing", async () => {
        const { sync, tasks } = layer({ 777: "bidirectional" });
        await finished(tasks, sync.sync.sync());
        server.account.groups = [];
        server.clearRequests();

        const info = await finished(tasks, sync.sync.sync(777));

        expect(info.result).toMatchObject({ successCount: 0, failCount: 0 });
        expect(server.requestsFor("/groups/777")).toEqual([]);
    });

    test("nothing syncs before the modes are known: one may be ignored", async () => {
        const { sync, tasks, syncModes } = layer(null);
        server.library(USER_ID).addItem({ key: "AAAAAAAA" });

        await finished(tasks, sync.sync.sync());
        expect(await db.items.count()).toBe(0);

        syncModes.set({});
        await finished(tasks, sync.sync.sync());
        expect(await db.items.count()).toBe(1);
    });

    test("a second sync while one runs reuses its task", async () => {
        const { sync, tasks } = layer();
        const all = sync.sync.sync();
        expect(sync.sync.sync()).toBe(all);
        const one = sync.sync.sync(USER_ID);
        expect(one).not.toBe(all);

        // Else they go on without the fake server.
        await finished(tasks, all);
        await finished(tasks, one);
    });

    test("a sync that changed items raises sync.changed for their libraries", async () => {
        const { sync, tasks } = layer();
        await finished(tasks, sync.sync.sync());
        expect(changed).toEqual([]);

        server.library(USER_ID).addItem({ key: "AAAAAAAA" });
        await finished(tasks, sync.sync.sync());

        expect(changed).toEqual([[USER_ID]]);
    });

    test("the remote count looks the library's type up", async () => {
        const { sync, tasks } = layer();
        await finished(tasks, sync.sync.sync());
        server.library(USER_ID).addItem({ key: "AAAAAAAA" });
        server.library(777).addItem({ key: "BBBBBBBB" });
        server.library(777).addItem({ key: "CCCCCCCC" });

        expect(await sync.sync.countRemoteChanges(USER_ID)).toBe(1);
        expect(await sync.sync.countRemoteChanges(777)).toBe(2);
        expect(server.requestsFor("/groups/777/items")).not.toHaveLength(0);
    });

    test("the remote count of a library not stored is refused", async () => {
        const { sync } = layer();

        await expect(sync.sync.countRemoteChanges(USER_ID)).rejects.toThrow(
            /not stored/,
        );
    });

    test("pending work counts every stored library, former groups too", async () => {
        const { sync } = layer();
        expect(await sync.sync.pendingWork()).toEqual({
            pushCount: 0,
            conflictCount: 0,
        });

        await seedLibrary({ id: USER_ID });
        // A group the account has left: its rows stay stored (1.x).
        await seedLibrary({ id: 999, type: "group" });
        await seedItem({
            libraryID: USER_ID,
            key: "NEWITEM1",
            syncStatus: "created",
        });
        await seedItem({
            libraryID: 999,
            key: "EDITED01",
            syncStatus: "updated",
        });
        await seedItem({
            libraryID: 999,
            key: "CONFLICT",
            syncStatus: "conflict",
        });
        await db.syncConflicts.put({
            libraryID: 999,
            key: "CONFLICT",
            kind: "changed",
            remoteVersion: 3,
            fields: [],
            createdAt: "2026-12-06T00:00:00Z",
        });
        await seedItem({
            libraryID: USER_ID,
            key: "SYNCED01",
            syncStatus: "synced",
        });

        expect(await sync.sync.pendingWork()).toEqual({
            pushCount: 2,
            conflictCount: 1,
        });
    });

    test("task updates are reported", async () => {
        const { sync, tasks } = layer();
        const id = sync.sync.sync();
        await finished(tasks, id);

        const states = updates.filter((u) => u.id === id).map((u) => u.status);
        expect(states[0]).toBe("pending");
        expect(states.at(-1)).toBe("completed");
    });

    test("library rows add what waits in each library", async () => {
        const { sync, tasks } = layer({ 777: "ignored" });
        expect(await sync.sync.libraries()).toEqual([]);
        await finished(tasks, sync.sync.sync());
        await seedItem({
            libraryID: USER_ID,
            key: "NEWITEM1",
            syncStatus: "created",
        });

        const rows = await sync.sync.libraries();

        expect(
            rows.map((r) => [r.id, r.mode, r.pushCount, r.conflictCount]),
        ).toEqual([
            [USER_ID, "bidirectional", 1, 0],
            [777, "ignored", 0, 0],
        ]);
        expect(rows[0]!.syncedAt).toBe(
            (await db.libraries.get(USER_ID))!.syncedAt,
        );
    });

    test("new modes apply to the rows and the next sync", async () => {
        const { sync, tasks, syncModes } = layer({ [USER_ID]: "ignored" });
        server.library(USER_ID).addItem({ key: "AAAAAAAA" });
        await finished(tasks, sync.sync.sync());
        expect(await db.items.count()).toBe(0);

        syncModes.set({ [USER_ID]: "readonly" });
        await finished(tasks, sync.sync.sync());

        expect(await db.items.count()).toBe(1);
        expect((await sync.sync.libraries())[0]!.mode).toBe("readonly");
    });
});
