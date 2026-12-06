/**
 * Desktop Zotero holds the write key: without one, or with one Zotero
 * refused, a sync still downloads, keeps local changes for later, and
 * reports the libraries whose uploads wait (decision of 2026-12-05: a 401
 * stops uploads, reads go on, the user is told).
 */
import { describe, test, expect, afterEach } from "vitest";
import { db, seedItem } from "../fakes/db";
import { createSyncHarness, API_KEY, USER_ID } from "../fakes/sync-harness";

import type { SyncHarness } from "../fakes/sync-harness";

let h: SyncHarness;
afterEach(() => h?.dispose());

async function status(key: string) {
    return (await db.items.get([USER_ID, key]))?.syncStatus;
}

describe("Local uploads without a write key", () => {
    test("downloads, keeps the change, reports the library", async () => {
        h = await createSyncHarness({
            backend: "local",
            localWriteKey: () => "",
        });
        h.server.library(USER_ID).addItem({ key: "REMOTE01" });
        await seedItem({
            libraryID: USER_ID,
            key: "NEWITEM1",
            syncStatus: "created",
        });

        const result = await h.sync.startSync();

        expect(result.successCount).toBe(1);
        expect(result.failCount).toBe(0);
        expect(result.uploadsBlocked).toEqual([USER_ID]);
        expect(await status("REMOTE01")).toBe("synced");
        expect(await status("NEWITEM1")).toBe("created");
        expect(h.server.requests.every((r) => r.method === "GET")).toBe(true);
    });

    test("nothing to upload is no warning", async () => {
        h = await createSyncHarness({
            backend: "local",
            localWriteKey: () => "",
        });
        h.server.library(USER_ID).addItem({ key: "REMOTE01" });

        const result = await h.sync.startSync();

        expect(result.uploadsBlocked).toEqual([]);
        expect(await status("REMOTE01")).toBe("synced");
    });

    test("a read-only library never waits for a key", async () => {
        h = await createSyncHarness({
            backend: "local",
            mode: "readonly",
            localWriteKey: () => "",
        });
        await seedItem({
            libraryID: USER_ID,
            key: "NEWITEM1",
            syncStatus: "created",
        });

        expect((await h.sync.startSync()).uploadsBlocked).toEqual([]);
    });
});

describe("Local write key refused mid-sync", () => {
    test("the 401 stops uploads; the download goes on", async () => {
        let key = "REVOKED1";
        h = await createSyncHarness({
            backend: "local",
            localWriteKey: () => key,
        });
        h.server.library(USER_ID).addItem({ key: "REMOTE01" });
        await seedItem({
            libraryID: USER_ID,
            key: "NEWITEM1",
            syncStatus: "created",
        });

        const result = await h.sync.startSync();

        expect(result.failCount).toBe(0);
        expect(result.uploadsBlocked).toEqual([USER_ID]);
        expect(await status("REMOTE01")).toBe("synced");
        expect(await status("NEWITEM1")).toBe("created");
        expect(h.host.logsAt("warn").map((l) => l.message)).toContainEqual(
            expect.stringMatching(/did not accept the write key/),
        );
        // One refused write, then no more tries with that key.
        const writes = h.server.requests.filter((r) => r.method !== "GET");
        expect(writes).toHaveLength(1);

        // The user authorizes again: the next sync uploads.
        key = API_KEY;
        const next = await h.sync.startSync();

        expect(next.uploadsBlocked).toEqual([]);
        expect(await status("NEWITEM1")).toBe("synced");
        expect(h.server.library(USER_ID).items.has("NEWITEM1")).toBe(true);
    });
});
