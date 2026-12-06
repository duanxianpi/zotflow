/**
 * Schema v8 adds the `meta` table to every database, 1.x's shared
 * `zotflow-dev` included, while vaults still on 1.x (schema v7) keep using
 * that database on the same device.
 */
import Dexie from "dexie";
import { afterEach, describe, expect, test } from "vitest";

import { ZotFlowDB } from "modules/store/worker";

let count = 0;
const opened: Dexie[] = [];

afterEach(async () => {
    for (const db of opened.splice(0)) {
        db.close();
        await Dexie.delete(db.name);
    }
});

/** A Dexie declaring only what 1.x declares at v7, for the tables used here. */
function asV7(name: string): Dexie {
    const db = new Dexie(name);
    db.version(7).stores({ keys: "&key", groups: "&id", libraries: "&id" });
    opened.push(db);
    return db;
}

describe("schema v8", () => {
    test("upgrades a v7 database and keeps its rows", async () => {
        const name = `zotflow-schema-${++count}`;
        const old = asV7(name);
        await old.table("keys").put({ key: "K", userID: 1, joinedGroups: [] });
        old.close();

        const db = new ZotFlowDB(name);
        opened.push(db);
        await db.open();

        expect(db.verno).toBe(8);
        expect(await db.keys.get("K")).toMatchObject({ userID: 1 });
        await db.meta.put({
            key: "claim",
            appId: "vault",
            userID: 1,
            claimedAt: "2026-12-05T00:00:00Z",
        });
        expect(await db.meta.get("claim")).toMatchObject({ appId: "vault" });
    });

    test("can still be opened by a v7 schema, as 1.x does", async () => {
        const name = `zotflow-schema-${++count}`;
        const db = new ZotFlowDB(name);
        opened.push(db);
        await db.keys.put({
            key: "K",
            userID: 1,
            username: "u",
            displayName: "",
            joinedGroups: [],
        });
        db.close();

        const old = asV7(name);
        await old.open();

        expect(old.isOpen()).toBe(true);
        expect(await old.table("keys").get("K")).toMatchObject({ userID: 1 });
    });
});
