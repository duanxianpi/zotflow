/** Which connection a config opens: what makes two configs the same one. */
import { describe, expect, test } from "vitest";

import { connectionIdentity } from "modules/connection/rules/identity";

import type {
    LocalConnectionConfig,
    WebConnectionConfig,
} from "modules/connection/contracts/config";

const web: WebConnectionConfig = {
    backend: "web",
    appId: "vault",
    userID: 7,
    apiKey: "K1",
    legacyDb: false,
    webdav: null,
    syncModes: {},
};
const local: LocalConnectionConfig = {
    backend: "local",
    appId: "vault",
    serverID: "SERVERA",
    userID: 7,
    writeKey: "",
    webdav: null,
    syncModes: {},
};

describe("connectionIdentity", () => {
    test("the Web: the vault and the user; the key is a credential", () => {
        expect(connectionIdentity(web)).toBe("web:vault:7");
        expect(connectionIdentity({ ...web, apiKey: "K2" })).toBe(
            "web:vault:7",
        );
        expect(connectionIdentity({ ...web, userID: 8 })).toBe("web:vault:8");
    });

    test("desktop Zotero: the vault and the Zotero database", () => {
        expect(connectionIdentity(local)).toBe("local:vault:SERVERA");
        expect(
            connectionIdentity({ ...local, userID: 0, writeKey: "LK" }),
        ).toBe("local:vault:SERVERA");
        expect(connectionIdentity({ ...local, serverID: "SERVERB" })).toBe(
            "local:vault:SERVERB",
        );
    });

    test("the same user on the two backends is two connections", () => {
        expect(connectionIdentity(web)).not.toBe(connectionIdentity(local));
    });
});
