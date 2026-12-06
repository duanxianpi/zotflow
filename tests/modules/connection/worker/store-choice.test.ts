/**
 * Which database a connection opens: its own, or 1.x's shared `zotflow-dev`
 * for the one vault that claims it (architecture decision 8).
 */
import { describe, expect, test } from "vitest";

import {
    chooseStore,
    localDbName,
    needsLegacyProbe,
    webDbName,
} from "modules/connection/worker/store-choice";

import type {
    LegacyProbe,
    StoreFacts,
} from "modules/connection/worker/store-choice";

const facts = (legacy: LegacyProbe | null, ownExists = false): StoreFacts => ({
    appId: "vault",
    userID: 7,
    ownExists,
    legacy,
});

describe("webDbName", () => {
    test("names the database for the vault and the user", () => {
        expect(webDbName("abc123", 7)).toBe("zotflow-abc123-web-7");
    });
});

describe("localDbName", () => {
    test("names the database for the vault and the Zotero database", () => {
        expect(localDbName("vault", "SERVERA")).toBe(
            "zotflow-vault-local-SERVERA",
        );
    });
});

describe("needsLegacyProbe", () => {
    test.each([
        [false, true, false],
        [false, false, true],
        [true, true, true],
        [true, false, true],
    ])(
        "claimed before %s, own exists %s: look %s",
        (claimedBefore, ownExists, look) => {
            expect(needsLegacyProbe(claimedBefore, ownExists)).toBe(look);
        },
    );
});

describe("chooseStore", () => {
    test("no zotflow-dev: the vault's own", () => {
        expect(chooseStore(facts(null))).toBe("own");
    });

    test("unclaimed, with this user's key, no own database yet: claim", () => {
        expect(chooseStore(facts({ userIDs: [3, 7], claim: null }))).toBe(
            "claim",
        );
    });

    test("unclaimed but holding another user's key: own", () => {
        expect(chooseStore(facts({ userIDs: [3], claim: null }))).toBe("own");
    });

    test("unclaimed, but the vault has its own database already: own", () => {
        expect(chooseStore(facts({ userIDs: [7], claim: null }, true))).toBe(
            "own",
        );
    });

    test("claimed by this vault for this user: legacy, own database or not", () => {
        const claim = { appId: "vault", userID: 7 };
        expect(chooseStore(facts({ userIDs: [7], claim }))).toBe("legacy");
        expect(chooseStore(facts({ userIDs: [7], claim }, true))).toBe(
            "legacy",
        );
    });

    test("claimed by another vault, or for another user: own", () => {
        expect(
            chooseStore(
                facts({ userIDs: [7], claim: { appId: "other", userID: 7 } }),
            ),
        ).toBe("own");
        expect(
            chooseStore(
                facts({ userIDs: [7], claim: { appId: "vault", userID: 3 } }),
            ),
        ).toBe("own");
    });
});
