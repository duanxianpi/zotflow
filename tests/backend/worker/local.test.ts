/**
 * The Local backend: desktop Zotero's Local API answers as the facts the
 * sync engine reads, against the fake server's Local flavor.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { alternateUserID, LocalBackend } from "backend/worker";
import { ZotFlowError, ZotFlowErrorCode } from "shared/error";
import { createFakeZoteroServer } from "../../sync/fakes/zotero-server";

import type { LibraryRef } from "backend/worker";
import type { FakeZoteroServer } from "../../sync/fakes/zotero-server";

const KEY = "LOCALKEY";
const SERVER = "SERVERAAAAAA";
const USER: LibraryRef = { type: "user", id: 1 };

let server: FakeZoteroServer;
let logs: string[];

function backend(
    options: {
        apiKey?: () => string;
        serverID?: string;
        onWriteRefused?: () => void;
        fetch?: (url: string, init?: RequestInit) => Promise<Response>;
    } = {},
): LocalBackend {
    return new LocalBackend({
        fetch: options.fetch ?? ((url, init) => globalThis.fetch(url, init)),
        serverID: options.serverID ?? SERVER,
        apiKey: options.apiKey ?? (() => KEY),
        log: (_level, message) => logs.push(message),
        onWriteRefused: options.onWriteRefused,
    });
}

/** The code and status a rejection carries. */
async function failure(promise: Promise<unknown>) {
    const error = await promise.then(
        () => undefined,
        (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ZotFlowError);
    const z = error as ZotFlowError;
    return {
        code: z.code,
        status: (z.data as { status?: number } | undefined)?.status,
        message: z.message,
    };
}

beforeEach(() => {
    server = createFakeZoteroServer({
        flavor: "local",
        serverID: SERVER,
        apiKey: KEY,
        userID: 1,
        joinedGroups: [7],
    });
    server.install();
    logs = [];
});

afterEach(() => server.restore());

describe("account", () => {
    test("the user comes from the alternate link, the groups from /users/0/groups", async () => {
        const account = await backend().account();

        expect(account.userID).toBe(1);
        expect(account.groups.map((g) => [g.id, g.name])).toEqual([
            [7, "Group 7"],
        ]);
        expect(account.access.user?.write).toBe(true);
        expect(server.requests.map((r) => r.path)).toEqual(["/users/0/groups"]);
    });

    test("a Zotero signed in to no account is user 0", () => {
        expect(alternateUserID(null)).toBe(0);
        expect(
            alternateUserID(
                '<http://127.0.0.1:23119/api/users/0/groups>; rel="last"',
            ),
        ).toBe(0);
        expect(
            alternateUserID(
                '<https://www.zotero.org/users/42/groups>; rel="alternate"',
            ),
        ).toBe(42);
    });
});

describe("reading", () => {
    test("every request says it is allowed; reads carry no key", async () => {
        server.library(1).addItem({ key: "AAAAAAAA" });

        await backend().itemVersions(USER, 0);

        const [request] = server.requests;
        expect(request!.headers.get("Zotero-Allowed-Request")).toBe("1");
        expect(request!.headers.get("Zotero-API-Key")).toBeNull();
        expect(request!.query.get("includeTrashed")).toBe("1");
    });

    test("lists trashed items too", async () => {
        const lib = server.library(1);
        lib.addItem({ key: "AAAAAAAA" });
        lib.addItem({ key: "TRASHED1", data: { deleted: 1 } });

        const listing = await backend().itemVersions(USER, 0);

        expect(Object.keys(listing.versions).sort()).toEqual([
            "AAAAAAAA",
            "TRASHED1",
        ]);
        expect(listing.version).toBe(lib.version);
    });

    test("fills in the empty fields the Local API leaves out", async () => {
        server.library(1).addItem({
            key: "AAAAAAAA",
            data: { itemType: "book", title: "T", extra: "", tags: [] },
        });

        const { objects } = await backend().items(USER, ["AAAAAAAA"], {
            csljson: false,
        });

        const data = objects[0]!.data as unknown as Record<string, unknown>;
        expect(data.title).toBe("T");
        expect(data.extra).toBe("");
        expect(data.tags).toEqual([]);
        expect(data.creators).toEqual([]);
        expect(data.collections).toEqual([]);
    });

    test("an answer from another Zotero database is refused", async () => {
        const error = await failure(
            backend({ serverID: "OTHERSERVER1" }).itemVersions(USER, 0),
        );

        expect(error.code).toBe(ZotFlowErrorCode.SERVER_MISMATCH);
    });

    test("no answer means Zotero is not running", async () => {
        const error = await failure(
            backend({
                fetch: () => Promise.reject(new TypeError("refused")),
            }).itemVersions(USER, 0),
        );

        expect(error.code).toBe(ZotFlowErrorCode.NETWORK_ERROR);
        expect(error.status).toBeUndefined();
        expect(error.message).toMatch(/Is it running/);
    });

    test("the Local API turned off is a setting to change", async () => {
        server.failNext({
            pathIncludes: "/items",
            status: 403,
            body: "Local API is not enabled",
        });

        const error = await failure(backend().itemVersions(USER, 0));

        expect(error.code).toBe(ZotFlowErrorCode.CONFIG_MISSING);
        expect(error.message).toMatch(/Allow other applications/);
    });
});

describe("writing", () => {
    test("a write carries the key and the server ID", async () => {
        const lib = server.library(1);

        const { response } = await backend().writeItems(
            USER,
            [{ key: "AAAAAAAA", version: 0, itemType: "book" }],
            lib.version,
        );

        expect(Object.keys(response.successful ?? {})).toEqual(["0"]);
        const [post] = server.requests;
        expect(post!.headers.get("Zotero-API-Key")).toBe(KEY);
        expect(post!.headers.get("Zotero-Server-ID")).toBe(SERVER);
        expect(post!.headers.get("If-Unmodified-Since-Version")).toBe("0");
    });

    test("deletes several items with the library precondition", async () => {
        const lib = server.library(1);
        lib.addItem({ key: "AAAAAAAA" });
        lib.addItem({ key: "BBBBBBBB" });

        await backend().deleteItems(
            USER,
            ["AAAAAAAA", "BBBBBBBB"],
            lib.version,
        );

        expect(lib.items.size).toBe(0);
    });

    test("without a key it cannot write", () => {
        expect(backend({ apiKey: () => "" }).capabilities.write).toBe(false);
        expect(backend().capabilities.write).toBe(true);
    });

    test("a refused key stops writing until another key comes", async () => {
        let key = "USEDUPKEY";
        const refused = vi.fn();
        const b = backend({ apiKey: () => key, onWriteRefused: refused });

        const error = await failure(b.writeItems(USER, [], 0));
        await failure(b.writeItems(USER, [], 0));

        expect(error.code).toBe(ZotFlowErrorCode.AUTH_INVALID);
        expect(error.status).toBe(401);
        expect(refused).toHaveBeenCalledTimes(1);
        expect(b.capabilities.write).toBe(false);

        key = KEY;
        expect(b.capabilities.write).toBe(true);
    });

    test("a stale precondition keeps its 412", async () => {
        const lib = server.library(1);
        lib.addItem({ key: "AAAAAAAA" });

        const error = await failure(
            backend().deleteItems(USER, ["AAAAAAAA"], 0),
        );

        expect(error.status).toBe(412);
    });
});
