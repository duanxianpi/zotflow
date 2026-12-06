/**
 * An open connection: the database its config names, and the backend that
 * holds its credentials, taken in place on an update.
 */
import Dexie from "dexie";
import { afterEach, describe, expect, test, vi } from "vitest";

import { LOCAL_ACCOUNT_ROW, openConnection } from "modules/connection/worker";

import type {
    LocalConnectionConfig,
    WebConnectionConfig,
} from "modules/connection/contracts/config";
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
    webdav: null,
    syncModes: {},
};
const LOCAL: LocalConnectionConfig = {
    backend: "local",
    appId: "vault",
    serverID: "SERVERA",
    userID: 0,
    writeKey: "",
    webdav: null,
    syncModes: {},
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
    test("the Web: its database, the Web backend, the key as account row", async () => {
        const connection = await open(WEB);

        expect(connection.facade.info()).toEqual({
            backend: "web",
            userID: 7,
            serverID: "",
            dbName: "zotflow-vault-web-7",
            legacyDb: false,
        });
        expect(connection.backend.kind).toBe("web");
        expect(connection.accountKey()).toBe("K1");

        connection.update({ ...WEB, apiKey: "K2" });

        expect(connection.accountKey()).toBe("K2");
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
        expect(connection.accountKey()).toBe(LOCAL_ACCOUNT_ROW);
        expect(connection.backend.capabilities.write).toBe(false);
    });

    test("desktop Zotero takes a write key and the signed-in user in place", async () => {
        const connection = await open(LOCAL);

        connection.update({ ...LOCAL, userID: 7, writeKey: "LK" });

        expect(connection.backend.capabilities.write).toBe(true);
        expect(connection.facade.info().userID).toBe(7);
        expect(connection.accountKey()).toBe(LOCAL_ACCOUNT_ROW);
    });
});
