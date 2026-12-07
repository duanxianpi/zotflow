/** The Zotero settings page's words for the connection's state. */
import { describe, expect, test } from "vitest";

import {
    describeStatus,
    describeWork,
} from "modules/connection/main/ui/settings-page";

import type { ConnectionInfo } from "modules/connection/protocol/rpc";

const LOCAL_INFO: ConnectionInfo = {
    backend: "local",
    userID: 0,
    serverID: "SERVERA",
    dbName: "zotflow-vault-local-SERVERA",
    legacyDb: false,
};

describe("describeStatus", () => {
    test("desktop Zotero's states", () => {
        expect(describeStatus({ kind: "searching" })).toBe(
            "Looking for desktop Zotero…",
        );
        expect(
            describeStatus({ kind: "noZotero", message: "not running" }),
        ).toBe("Desktop Zotero not found");
        expect(
            describeStatus({
                kind: "connected",
                backend: "local",
                info: LOCAL_INFO,
                problem: null,
                zotero: {
                    state: "answering",
                    problem: null,
                    other: null,
                    canUpload: false,
                },
            }),
        ).toBe("Connected to desktop Zotero");
    });
});

describe("describeWork", () => {
    test("names only what waits, singular or plural", () => {
        expect(describeWork({ pushCount: 1, conflictCount: 0 })).toBe(
            "1 change to upload",
        );
        expect(describeWork({ pushCount: 0, conflictCount: 3 })).toBe(
            "3 conflicts to resolve",
        );
        expect(describeWork({ pushCount: 2, conflictCount: 1 })).toBe(
            "2 changes to upload and 1 conflict to resolve",
        );
    });
});
