/**
 * An open connection: the database its config names, and the backend that
 * holds its credentials, taken in place on an update.
 */
import Dexie from "dexie";
import { afterEach, describe, expect, test, vi } from "vitest";

import { ACCOUNT_ROWS, openConnection } from "modules/connection/worker";

import type {
    LocalConnectionConfig,
    WebConnectionConfig,
} from "modules/connection/core/config";
import type { ConnectionDeps, OpenConnection } from "modules/connection/worker";

const opened: OpenConnection[] = [];

afterEach(async () => {
    for (const connection of opened.splice(0)) connection.dispose();
    for (const name of await Dexie.getDatabaseNames()) await Dexie.delete(name);
});

const WEB: WebConnectionConfig = {
    backend: "web",
    appId: "vault",
    userID: 7,
    apiKey: "K1",
    legacyDb: false,
};
const LOCAL: LocalConnectionConfig = {
    backend: "local",
    appId: "vault",
    serverID: "SERVERA",
    userID: 0,
    writeKey: "",
};

function deps(): ConnectionDeps & { refused: ReturnType<typeof vi.fn> } {
    const refused = vi.fn();
    return {
        log: vi.fn(),
        backendLog: vi.fn(),
        fetch: () => Promise.reject(new TypeError("no network in this test")),
        sleep: () => Promise.resolve(),
        onWriteRefused: refused,
        refused,
    };
}

async function open(config: WebConnectionConfig | LocalConnectionConfig) {
    const connection = await openConnection(config, deps());
    opened.push(connection);
    return connection;
}

describe("openConnection", () => {
    test("the Web: its database, the Web backend, the account row under a fixed name", async () => {
        const connection = await open(WEB);

        expect(connection.facade.info()).toEqual({
            backend: "web",
            userID: 7,
            serverID: "",
            dbName: "zotflow-vault-web-7",
            legacyDb: false,
        });
        expect(connection.backend.kind).toBe("web");
        expect(connection.accountRow).toBe(ACCOUNT_ROWS.web);
    });

    test("a row named by the API key takes the fixed name; no key stays", async () => {
        const first = await open(WEB);
        const row = (key: string, userID: number, username: string) => ({
            key,
            userID,
            username,
            displayName: "",
            access: {},
            joinedGroups: [5],
        });
        await first.db.keys.bulkPut([
            row("A-REPLACED-KEY", 7, "before"),
            row("K1", 7, "alice"),
            // Another account's, which a 1.x vault may still use.
            row("OTHERS", 8, "bob"),
        ]);
        first.dispose();

        const { db } = await open(WEB);

        expect(await db.keys.get(ACCOUNT_ROWS.web)).toMatchObject({
            userID: 7,
            username: "alice",
            joinedGroups: [5],
        });
        expect((await db.keys.toArray()).map((r) => r.key).sort()).toEqual([
            "OTHERS",
            ACCOUNT_ROWS.web,
        ]);
    });

    test("a newer row under the fixed name is kept", async () => {
        const first = await open(WEB);
        const row = {
            userID: 7,
            displayName: "",
            access: {},
            joinedGroups: [],
        };
        await first.db.keys.bulkPut([
            { ...row, key: "K1", username: "old" },
            { ...row, key: ACCOUNT_ROWS.web, username: "new" },
        ]);
        first.dispose();

        const { db } = await open(WEB);

        expect((await db.keys.toArray()).map((r) => r.username)).toEqual([
            "new",
        ]);
    });

    test("desktop Zotero: the database named for Zotero's, the Local backend", async () => {
        const connection = await open(LOCAL);

        expect(connection.facade.info()).toEqual({
            backend: "local",
            userID: 0,
            serverID: "SERVERA",
            dbName: "zotflow-vault-local-SERVERA",
            legacyDb: false,
        });
        expect(connection.backend.kind).toBe("local");
        expect(connection.accountRow).toBe(ACCOUNT_ROWS.local);
        expect(connection.backend.capabilities.write).toBe(false);
    });

    test("desktop Zotero takes a write key and the signed-in user in place", async () => {
        const connection = await open(LOCAL);

        connection.update({ ...LOCAL, userID: 7, writeKey: "LK" });

        expect(connection.backend.capabilities.write).toBe(true);
        expect(connection.facade.info().userID).toBe(7);
        expect(connection.accountRow).toBe(ACCOUNT_ROWS.local);
    });
});
