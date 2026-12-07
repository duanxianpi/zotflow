/**
 * Answers that cannot be taken at face value (docs/refactor-1.8/audit.md,
 * group A): a write answered 5xx that landed, a success that states no
 * version, an upload refused as a whole, an item refused for a collection
 * Zotero no longer has, a library whose version went back, and no answer at
 * all (B3).
 */
import { afterEach, describe, expect, test } from "vitest";
import { fullSync } from "modules/sync/worker/download";

import { deleteLocalItems, mutateItem } from "modules/store/worker";
import { db, seedItem } from "../fakes/db";
import {
    BACKEND,
    createSyncHarness,
    SERVER_ID,
    USER_ID,
} from "../fakes/sync-harness";

import type { SyncHarness } from "../fakes/sync-harness";

let h: SyncHarness;
let restoreFetch: (() => void) | undefined;
afterEach(() => {
    restoreFetch?.();
    restoreFetch = undefined;
    h?.dispose();
});

const row = (key: string) => db.items.get([USER_ID, key]);
const conflict = (key: string) => db.syncConflicts.get([USER_ID, key]);
const setTitle = (key: string, title: string) =>
    mutateItem(db, USER_ID, key, (d) => {
        (d as { title?: string }).title = title;
    });
const posts = () => h.server.requests.filter((r) => r.method === "POST");
const keysOf = (body: unknown) =>
    (body as { key: string }[]).map((object) => object.key);

/** A library with these items, synced. */
async function synced(...keys: string[]) {
    h = await createSyncHarness();
    const lib = h.server.library(USER_ID);
    for (const key of keys) lib.addItem({ key, data: { title: key } });
    await h.sync.startSync();
    h.server.clearRequests();
    return lib;
}

describe("a write answered 5xx that Zotero stored (A1)", () => {
    // The Web waits out a 503 and sends again; the rest fail at once.
    test.each([500, 502, 504])(
        "%i: deleting the new item afterwards deletes it in Zotero too",
        async (status) => {
            const lib = await synced();
            await seedItem({
                libraryID: USER_ID,
                key: "NEWITEM1",
                syncStatus: "created",
            });
            h.server.failNext({ method: "POST", status, applied: true });
            expect((await h.sync.startSync()).failCount).toBe(1);
            expect(lib.items.has("NEWITEM1")).toBe(true);

            await deleteLocalItems(db, USER_ID, ["NEWITEM1"]);
            await h.sync.startSync();
            await h.sync.startSync();

            expect(lib.items.has("NEWITEM1")).toBe(false);
            expect(await row("NEWITEM1")).toBeUndefined();
            expect(await db.uploadJournal.count()).toBe(0);
        },
    );

    test("a later edit of the same field is no conflict with one's own write", async () => {
        const lib = await synced("AAAAAAAA");
        await setTitle("AAAAAAAA", "first");
        h.server.failNext({ method: "POST", status: 502, applied: true });
        await h.sync.startSync();

        await setTitle("AAAAAAAA", "second");
        await h.sync.startSync();
        await h.sync.startSync();

        expect(await conflict("AAAAAAAA")).toBeUndefined();
        expect(lib.items.get("AAAAAAAA")!.data.title).toBe("second");
    });

    test.runIf(BACKEND === "web")(
        "a 503 is sent again, and the 412 that brings is one's own write",
        async () => {
            const lib = await synced("AAAAAAAA");
            await setTitle("AAAAAAAA", "first");
            h.server.failNext({ method: "POST", status: 503, applied: true });
            // Edited while the request waits to be sent again.
            const real = globalThis.fetch;
            let sent = 0;
            globalThis.fetch = async (input, init) => {
                if (init?.method === "POST" && ++sent === 2)
                    await setTitle("AAAAAAAA", "second");
                return real(input, init);
            };
            restoreFetch = () => (globalThis.fetch = real);

            const result = await h.sync.startSync();

            expect(result.failCount).toBe(0);
            expect(await conflict("AAAAAAAA")).toBeUndefined();
            expect(lib.items.get("AAAAAAAA")!.data.title).toBe("second");
            expect((await row("AAAAAAAA"))!.syncStatus).toBe("synced");
        },
    );

    test("a refusal clears the journal: nothing landed", async () => {
        await synced("AAAAAAAA");
        await setTitle("AAAAAAAA", "mine");
        h.server.failNext({ method: "POST", status: 403 });

        await h.sync.startSync();

        expect(await db.uploadJournal.count()).toBe(0);
        expect((await row("AAAAAAAA"))!.syncStatus).toBe("updated");
    });
});

describe("a success that is not a whole answer (A3)", () => {
    const named = { "Zotero-Server-ID": SERVER_ID };

    test("an empty listing without a version deletes nothing", async () => {
        await synced("AAAAAAAA", "BBBBBBBB");
        const before = await db.libraries.get(USER_ID);
        h.server.failNext({
            always: true,
            status: 200,
            body: {},
            headers: BACKEND === "local" ? named : {},
            when: (r) => r.query.get("format") === "versions",
        });

        for (let i = 0; i < 2; i++) {
            const result = await h.sync.startSync();
            expect(result.failures[0]!.message).toContain(
                "does not state the library version",
            );
        }

        expect(await db.items.count()).toBe(2);
        expect((await db.libraries.get(USER_ID))!.itemVersion).toBe(
            before!.itemVersion,
        );
    });

    test("nor does one a full sync reads", async () => {
        await synced("AAAAAAAA", "BBBBBBBB");
        await db.libraries.update(USER_ID, { needsFullSync: true });
        h.server.failNext({
            always: true,
            status: 200,
            body: {},
            headers: BACKEND === "local" ? named : {},
            when: (r) =>
                r.query.get("format") === "versions" &&
                r.path.endsWith("/items"),
        });

        expect((await h.sync.startSync()).failCount).toBe(1);
        expect(await db.items.count()).toBe(2);
    });

    test.runIf(BACKEND === "local")(
        "an answer that names no Zotero database is not Zotero's",
        async () => {
            await synced("AAAAAAAA");
            h.server.failNext({
                always: true,
                status: 200,
                body: {},
                headers: { "Last-Modified-Version": "999" },
            });

            const result = await h.sync.startSync();

            expect(result.failures[0]!.message).toContain(
                "does not name a Zotero database",
            );
            expect(await db.items.count()).toBe(1);
        },
    );

    test("a write whose answer states no version may have landed", async () => {
        const lib = await synced("AAAAAAAA");
        await setTitle("AAAAAAAA", "mine");
        h.server.failNext({
            method: "POST",
            applied: true,
            status: 200,
            body: {},
            headers: named,
        });

        expect((await h.sync.startSync()).failCount).toBe(1);
        expect(await db.uploadJournal.count()).toBe(1);

        await h.sync.startSync();
        expect(await conflict("AAAAAAAA")).toBeUndefined();
        expect((await row("AAAAAAAA"))!.syncStatus).toBe("synced");
        expect(lib.items.get("AAAAAAAA")!.data.title).toBe("mine");
    });
});

describe("an upload refused as a whole (A4)", () => {
    test("a library that may not be changed is still downloaded, once", async () => {
        const lib = await synced("AAAAAAAA", "BBBBBBBB");
        await setTitle("AAAAAAAA", "mine");
        lib.updateItem("BBBBBBBB", { title: "theirs" });
        await db.libraries.update(USER_ID, { itemVersion: lib.version - 1 });
        h.server.failNext({ always: true, method: "POST", status: 403 });

        const result = await h.sync.startSync();

        expect(result.failCount).toBe(0);
        expect(result.uploadsRefused).toMatchObject([
            { libraryID: USER_ID, name: "My Library" },
        ]);
        expect(result.uploadsRefused[0]!.message).not.toContain("API key");
        expect((await row("BBBBBBBB"))!.title).toBe("theirs");
        expect((await row("AAAAAAAA"))!.syncStatus).toBe("updated");
        expect(posts()).toHaveLength(1);

        // Allowed again: the change goes up by itself.
        h.server.clearFailures();
        expect((await h.sync.startSync()).uploadsRefused).toEqual([]);
        expect(lib.items.get("AAAAAAAA")!.data.title).toBe("mine");
    });

    test("so is one that refuses a deletion", async () => {
        const lib = await synced("AAAAAAAA", "BBBBBBBB");
        await deleteLocalItems(db, USER_ID, ["AAAAAAAA"]);
        h.server.failNext({ always: true, method: "DELETE", status: 403 });

        const result = await h.sync.startSync();

        expect(result.uploadsRefused).toHaveLength(1);
        expect(await db.syncDeleteLog.count()).toBe(1);
        expect(lib.items.has("AAAAAAAA")).toBe(true);
    });

    test("a change the download settles leaves nothing to say", async () => {
        const lib = await synced("AAAAAAAA");
        await setTitle("AAAAAAAA", "same");
        lib.updateItem("AAAAAAAA", { title: "same" });
        h.server.failNext({ always: true, method: "POST", status: 403 });

        expect((await h.sync.startSync()).uploadsRefused).toEqual([]);
    });

    test("a request too large is halved until the row at fault is alone", async () => {
        const keys = Array.from({ length: 8 }, (_, i) => `ITEM000${i + 2}`);
        const lib = await synced(...keys);
        for (const key of keys) await setTitle(key, `${key} mine`);
        h.server.failNext({
            always: true,
            method: "POST",
            status: 413,
            when: (r) => keysOf(r.body).includes("ITEM0005"),
        });

        const result = await h.sync.startSync();

        expect(result.uploadsRefused).toEqual([]);
        for (const key of keys) {
            expect(lib.items.get(key)!.data.title).toBe(
                key === "ITEM0005" ? key : `${key} mine`,
            );
        }
        expect(await conflict("ITEM0005")).toMatchObject({
            kind: "refused",
            remoteVersion: lib.items.get("ITEM0005")!.version,
        });
        expect((await conflict("ITEM0005"))!.error).toContain("413");
    });

    test("a new child is not sent when its new parent was refused", async () => {
        const lib = await synced();
        await seedItem({
            libraryID: USER_ID,
            key: "PARENT22",
            syncStatus: "created",
        });
        await seedItem({
            libraryID: USER_ID,
            key: "CHILD222",
            itemType: "note",
            parentItem: "PARENT22",
            syncStatus: "created",
        });
        h.server.failNext({
            always: true,
            method: "POST",
            status: 413,
            when: (r) => keysOf(r.body).includes("PARENT22"),
        });

        await h.sync.startSync();

        expect(lib.items.size).toBe(0);
        expect(posts().map((r) => keysOf(r.body))).toEqual([
            ["PARENT22", "CHILD222"],
            ["PARENT22"],
        ]);
        expect(await conflict("CHILD222")).toBeUndefined();
    });

    test("a 400 for one row among accepted ones is that row's", async () => {
        const lib = await synced("AAAAAAAA", "BBBBBBBB");
        await setTitle("AAAAAAAA", "a");
        await setTitle("BBBBBBBB", "b");
        h.server.failNext({
            always: true,
            method: "POST",
            status: 400,
            when: (r) => keysOf(r.body).includes("AAAAAAAA"),
        });

        const result = await h.sync.startSync();

        expect(result.uploadsRefused).toEqual([]);
        expect(await conflict("AAAAAAAA")).toMatchObject({ kind: "refused" });
        expect(lib.items.get("BBBBBBBB")!.data.title).toBe("b");
    });

    test("a 400 for everything is the request's: no row becomes a conflict", async () => {
        const keys = Array.from({ length: 8 }, (_, i) => `ITEM000${i + 2}`);
        await synced(...keys);
        for (const key of keys) await setTitle(key, "mine");
        h.server.failNext({ always: true, method: "POST", status: 400 });

        const result = await h.sync.startSync();

        expect(result.uploadsRefused).toHaveLength(1);
        expect(await db.syncConflicts.count()).toBe(0);
        // Halved down to three rows alone, not to all eight.
        expect(posts().length).toBeLessThan(9);
    });

    test("a 5xx still ends the library's sync", async () => {
        await synced("AAAAAAAA");
        await setTitle("AAAAAAAA", "mine");
        h.server.failNext({ method: "POST", status: 500 });

        const result = await h.sync.startSync();

        expect(result.failCount).toBe(1);
        expect(result.uploadsRefused).toEqual([]);
    });
});

describe("an item in a collection Zotero no longer has (A5)", () => {
    async function inCollections() {
        h = await createSyncHarness();
        const lib = h.server.library(USER_ID);
        lib.addCollection({ key: "KEPTCOLL" });
        lib.addCollection({ key: "GONECOLL" });
        lib.addItem({ key: "AAAAAAAA", data: { title: "t" } });
        await h.sync.startSync();
        await mutateItem(db, USER_ID, "AAAAAAAA", (d) => {
            d.collections = ["KEPTCOLL", "GONECOLL"];
            (d as { title?: string }).title = "mine";
        });
        h.server.clearRequests();
        return lib;
    }

    test("is uploaded without it, the rest kept", async () => {
        const lib = await inCollections();
        lib.deleteCollection("GONECOLL");

        await h.sync.startSync();

        expect(lib.items.get("AAAAAAAA")!.data).toMatchObject({
            title: "mine",
            collections: ["KEPTCOLL"],
        });
        expect(await row("AAAAAAAA")).toMatchObject({
            syncStatus: "synced",
            collections: ["KEPTCOLL"],
        });
        // The 412 for the deletion, the refusal, and the one that went.
        expect(posts()).toHaveLength(3);
    });

    test("also when the collection goes while the sync runs", async () => {
        const lib = await inCollections();
        const real = globalThis.fetch;
        let sent = false;
        globalThis.fetch = async (input, init) => {
            if (init?.method === "POST" && !sent) {
                sent = true;
                lib.deleteCollection("GONECOLL");
            }
            return real(input, init);
        };
        restoreFetch = () => (globalThis.fetch = real);

        await h.sync.startSync();

        expect(lib.items.get("AAAAAAAA")!.data.collections).toEqual([
            "KEPTCOLL",
        ]);
        expect(await db.collections.get([USER_ID, "GONECOLL"])).toBeUndefined();
    });

    test("a refusal with no missing collection to drop is a conflict", async () => {
        const lib = await inCollections();
        lib.rejectWrite("AAAAAAAA", {
            code: 409,
            message: "Collection KEPTCOLL not found",
        });

        await h.sync.startSync();

        expect(await conflict("AAAAAAAA")).toMatchObject({
            kind: "refused",
            error: "409: Collection KEPTCOLL not found",
        });
        expect((await row("AAAAAAAA"))!.collections).toEqual([
            "KEPTCOLL",
            "GONECOLL",
        ]);
        expect(posts()).toHaveLength(1);
    });

    test("so is another refusal about collections", async () => {
        const lib = await inCollections();
        lib.rejectWrite("AAAAAAAA", {
            code: 400,
            message: "'collections' property must be an array",
        });

        await h.sync.startSync();

        expect(await conflict("AAAAAAAA")).toMatchObject({ kind: "refused" });
    });
});

describe("a library whose version went back (A6)", () => {
    async function rewound() {
        const lib = await synced("AAAAAAAA", "BBBBBBBB");
        const backup = h.server.saveState();
        for (let i = 0; i < 5; i++)
            lib.updateItem("AAAAAAAA", { title: `v${i}` });
        await h.sync.startSync();
        h.server.loadState(backup);
        lib.updateItem("AAAAAAAA", { title: "after the restore" });
        h.server.clearRequests();
        return lib;
    }

    test("is neither downloaded nor uploaded, and the cursor stays", async () => {
        const lib = await rewound();
        await setTitle("BBBBBBBB", "mine");
        const before = await db.libraries.get(USER_ID);

        const result = await h.sync.startSync();

        expect(result.failures[0]!.message).toContain("older than");
        expect(posts()).toHaveLength(0);
        expect((await row("AAAAAAAA"))!.title).toBe("v4");
        expect(lib.items.get("BBBBBBBB")!.data.title).toBe("BBBBBBBB");
        const after = await db.libraries.get(USER_ID);
        expect(after!.itemVersion).toBe(before!.itemVersion);
        expect(after!.collectionVersion).toBe(before!.collectionVersion);
    });

    test("nor does a full sync or a check for changes pass it over", async () => {
        await rewound();
        await expect(fullSync(h.run())).rejects.toMatchObject({
            code: "SERVER_BEHIND",
        });
        await expect(
            h.sync.countRemoteChanges({ type: "user", id: USER_ID }),
        ).rejects.toMatchObject({ code: "SERVER_BEHIND" });
        expect(await db.items.count()).toBe(2);
    });

    test("the other libraries still sync", async () => {
        h = await createSyncHarness({ groups: [{ id: 7 }] });
        h.server.library(7, "group").addItem({ key: "GROUPITM" });
        await db.libraries.update(USER_ID, { itemVersion: 50 });

        const result = await h.sync.startSync();

        expect(result.failures.map((f) => f.libraryID)).toEqual([USER_ID]);
        expect(await db.items.get([7, "GROUPITM"])).toBeDefined();
    });
});

describe("two syncs of one library", () => {
    /** Holds the first matching request until `release`. */
    function hold(method: string) {
        const real = globalThis.fetch;
        let release!: () => void;
        let reached!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        const held = new Promise<void>((resolve) => (reached = resolve));
        let done = false;
        globalThis.fetch = async (input, init) => {
            if (!done && (init?.method ?? "GET").toUpperCase() === method) {
                done = true;
                reached();
                await gate;
            }
            return real(input, init);
        };
        restoreFetch = () => (globalThis.fetch = real);
        return { held, release };
    }

    test("the one that waited takes the mode as it is then (B1)", async () => {
        const lib = await synced("AAAAAAAA");
        const { held, release } = hold("GET");
        const first = h.sync.startSync();
        await held;
        const second = h.sync.startSync(undefined, undefined, USER_ID);
        // Let the second reach the lock.
        await new Promise((resolve) => setTimeout(resolve, 20));
        h.modes[USER_ID] = "ignored";
        release();

        expect((await first).successCount).toBe(1);
        expect(await second).toMatchObject({
            successCount: 0,
            failCount: 0,
            syncedLibraryIDs: [],
        });
        expect(lib.items.size).toBe(1);
    });

    test("each reports its own download (D4)", async () => {
        h = await createSyncHarness({ groups: [{ id: 7 }] });
        h.server.library(USER_ID).addItem({ key: "AAAAAAAA" });
        h.server.library(7, "group").addItem({ key: "GROUPITM" });
        const messages: Record<"user" | "group", string[]> = {
            user: [],
            group: [],
        };

        await Promise.all([
            h.sync.startSync(
                undefined,
                (_d, _t, m) => messages.user.push(m),
                USER_ID,
            ),
            h.sync.startSync(
                undefined,
                (_d, _t, m) => messages.group.push(m),
                7,
            ),
        ]);

        expect(messages.user).toContain(
            "Syncing library: My Library (1/1 items)",
        );
        expect(messages.group).toContain(
            "Syncing library: Group 7 (1/1 items)",
        );
        expect(messages.user.join()).not.toContain("Group 7");
        expect(messages.group.join()).not.toContain("My Library");
    });
});

describe("a request that never gets an answer (B3)", () => {
    /** `fetch` that hangs on `method`, after Zotero handled the request. */
    function hang(method: string): Promise<void> {
        const real = globalThis.fetch;
        restoreFetch = () => (globalThis.fetch = real);
        return new Promise((reached) => {
            globalThis.fetch = async (input, init) => {
                const answer = await real(input, init);
                if ((init?.method ?? "GET") !== method) return answer;
                reached();
                return new Promise<Response>(() => {});
            };
        });
    }

    test("cancelling ends the sync, and the next one can start", async () => {
        await synced("AAAAAAAA");
        const reached = hang("GET");
        const controller = new AbortController();
        const sync = h.sync.startSync(controller.signal);
        await reached;
        // One that waits for the library can be cancelled too.
        const waiting = new AbortController();
        const second = h.sync.startSync(waiting.signal);
        waiting.abort();
        await expect(second).rejects.toThrow("Aborted");

        controller.abort();
        await expect(sync).rejects.toThrow("Aborted");

        restoreFetch!();
        expect((await h.sync.startSync()).successCount).toBe(1);
    });

    test("a cancelled write that landed is recognized as one's own", async () => {
        const lib = await synced("AAAAAAAA");
        await setTitle("AAAAAAAA", "first");
        const reached = hang("POST");
        const controller = new AbortController();
        const sync = h.sync.startSync(controller.signal);
        await reached;
        controller.abort();
        await expect(sync).rejects.toThrow("Aborted");
        expect(await db.uploadJournal.count()).toBe(1);

        restoreFetch!();
        await setTitle("AAAAAAAA", "second");
        await h.sync.startSync();

        expect(await conflict("AAAAAAAA")).toBeUndefined();
        expect(lib.items.get("AAAAAAAA")!.data.title).toBe("second");
        expect(await db.uploadJournal.count()).toBe(0);
    });
});
