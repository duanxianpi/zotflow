/**
 * Opening a connection's database on (fake) IndexedDB, with 1.x's shared
 * `zotflow-dev` around in the states a device can have it in.
 */
import Dexie from "dexie";
import { afterEach, describe, expect, test, vi } from "vitest";

import {
    LEGACY_DB_NAME,
    webDbName,
} from "modules/connection/worker/store-choice";
import {
    openConnectionStore,
    openLocalStore,
} from "modules/connection/worker/stores";
import { ZotFlowDB } from "modules/store/worker";
import { ZotFlowErrorCode } from "common/error";

import type { OpenedStore } from "modules/connection/worker/stores";

const APP = "vault";
const USER = 7;
const opened: OpenedStore[] = [];

afterEach(async () => {
    for (const store of opened.splice(0)) store.db.close();
    for (const name of await Dexie.getDatabaseNames()) await Dexie.delete(name);
});

async function open(
    request: Partial<Parameters<typeof openConnectionStore>[0]> = {},
) {
    const store = await openConnectionStore(
        { appId: APP, userID: USER, claimedBefore: false, ...request },
        () => "2026-12-05T00:00:00Z",
    );
    opened.push(store);
    return store;
}

/** `zotflow-dev` as 1.x left it: schema v7, a key row per user. */
async function legacyV7(userIDs: number[], claim?: object) {
    const db = new Dexie(LEGACY_DB_NAME);
    db.version(7).stores({ keys: "&key", libraries: "&id" });
    for (const userID of userIDs) {
        await db.table("keys").put({ key: `K${userID}`, userID });
    }
    await db.table("libraries").put({ id: userIDs[0] ?? 1, name: "Mine" });
    db.close();
    if (claim !== undefined) {
        const v8 = new ZotFlowDB(LEGACY_DB_NAME);
        await v8.meta.put({ key: "claim", claimedAt: "", ...claim } as never);
        v8.close();
    }
}

async function claimOf(): Promise<unknown> {
    const db = new ZotFlowDB(LEGACY_DB_NAME);
    try {
        return await db.meta.get("claim");
    } finally {
        db.close();
    }
}

describe("openConnectionStore", () => {
    test("without zotflow-dev: creates the vault's own database", async () => {
        const store = await open();

        expect(store.dbName).toBe(webDbName(APP, USER));
        expect(store).toMatchObject({ legacyDb: false, claimedNow: false });
        expect(store.db.verno).toBe(8);
        expect(await Dexie.getDatabaseNames()).not.toContain(LEGACY_DB_NAME);
    });

    test("claims an unclaimed zotflow-dev holding this user's key, keeping its data", async () => {
        await legacyV7([3, USER]);

        const store = await open();

        expect(store).toMatchObject({
            dbName: LEGACY_DB_NAME,
            legacyDb: true,
            claimedNow: true,
        });
        expect(await store.db.libraries.toArray()).toHaveLength(1);
        expect(await store.db.meta.get("claim")).toEqual({
            key: "claim",
            appId: APP,
            userID: USER,
            claimedAt: "2026-12-05T00:00:00Z",
        });
        expect(await Dexie.getDatabaseNames()).not.toContain(
            webDbName(APP, USER),
        );
    });

    test("reopens zotflow-dev it claimed before", async () => {
        await legacyV7([USER], { appId: APP, userID: USER });

        const store = await open({ claimedBefore: true });

        expect(store).toMatchObject({
            dbName: LEGACY_DB_NAME,
            legacyDb: true,
            claimedNow: false,
        });
    });

    test("leaves zotflow-dev to the vault that claimed it", async () => {
        await legacyV7([USER], { appId: "other", userID: USER });

        const store = await open();

        expect(store.dbName).toBe(webDbName(APP, USER));
        expect(await claimOf()).toMatchObject({ appId: "other" });
    });

    test("does not claim zotflow-dev holding only other users' keys, nor upgrade it", async () => {
        await legacyV7([3]);

        const store = await open();

        expect(store.dbName).toBe(webDbName(APP, USER));
        const probe = new Dexie(LEGACY_DB_NAME);
        await probe.open();
        expect(probe.tables.map((t) => t.name)).not.toContain("meta");
        probe.close();
    });

    test("does not claim once the vault has its own database", async () => {
        const first = await open();
        first.db.close();
        await legacyV7([USER]);

        const store = await open();

        expect(store.dbName).toBe(webDbName(APP, USER));
        expect(await claimOf()).toBeUndefined();
    });

    test("opens its own database when the remembered claim is gone", async () => {
        await legacyV7([USER], { appId: "other", userID: USER });

        const store = await open({ claimedBefore: true });

        expect(store).toMatchObject({
            dbName: webDbName(APP, USER),
            legacyDb: false,
        });
    });

    test("of two vaults claiming at once, one wins", async () => {
        await legacyV7([USER]);

        const [a, b] = await Promise.all([
            openConnectionStore({
                appId: "a",
                userID: USER,
                claimedBefore: false,
            }),
            openConnectionStore({
                appId: "b",
                userID: USER,
                claimedBefore: false,
            }),
        ]);
        opened.push(a, b);

        expect([a.legacyDb, b.legacyDb].sort()).toEqual([false, true]);
        const winner = a.legacyDb ? "a" : "b";
        expect(await claimOf()).toMatchObject({ appId: winner });
        expect((a.legacyDb ? b : a).dbName).toBe(
            webDbName(winner === "a" ? "b" : "a", USER),
        );
    });

    test("reports a failure to open as DB_OPEN_FAILED", async () => {
        const exists = vi
            .spyOn(Dexie, "exists")
            .mockRejectedValue(new Error("storage unavailable"));
        try {
            await expect(open()).rejects.toMatchObject({
                code: ZotFlowErrorCode.DB_OPEN_FAILED,
                message: expect.stringContaining("storage unavailable"),
            });
        } finally {
            exists.mockRestore();
        }
    });
});

describe("openLocalStore", () => {
    test("opens the database named for the Zotero database, never zotflow-dev", async () => {
        await legacyV7([USER]);

        const store = await openLocalStore(APP, "SERVERA");
        opened.push(store);

        expect(store).toMatchObject({
            dbName: "zotflow-vault-local-SERVERA",
            legacyDb: false,
            claimedNow: false,
        });
        expect(await claimOf()).toBeUndefined();
    });
});
