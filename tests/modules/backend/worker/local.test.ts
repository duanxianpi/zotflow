/**
 * The Local backend: desktop Zotero's Local API answers as the facts the
 * sync engine reads, against the fake server's Local flavor.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
    alternateUserID,
    authorizeLocal,
    LocalBackend,
    probeLocalZotero,
} from "modules/backend/worker";
import { ZotFlowError, ZotFlowErrorCode } from "common/error";
import { createFakeZoteroServer } from "../../sync/fakes/zotero-server";

import type { LibraryRef } from "modules/backend/worker";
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

    test("trashed items, which a list by key leaves out, come one by one", async () => {
        const lib = server.library(1);
        lib.addItem({ key: "LIVEITEM" });
        lib.addItem({ key: "TRASHED1", data: { deleted: 1 } });
        lib.addItem({
            key: "CHILDOF1",
            data: { itemType: "note", parentItem: "TRASHED1" },
        });
        const libraryVersion = lib.version;

        const fetched = await backend().items(
            USER,
            ["LIVEITEM", "TRASHED1", "CHILDOF1", "GONEGONE"],
            { csljson: false },
        );

        expect(fetched.objects.map((o) => o.key).sort()).toEqual([
            "CHILDOF1",
            "LIVEITEM",
            "TRASHED1",
        ]);
        // The single fetches' headers carry the items' own versions.
        expect(fetched.version).toBe(libraryVersion);
        expect(
            (
                fetched.objects.find((o) => o.key === "CHILDOF1")!
                    .data as unknown as Record<string, unknown>
            ).tags,
        ).toEqual([]);
        expect(
            server.requests.map((r) => r.path).filter((p) => /items\//.test(p)),
        ).toEqual([
            "/users/1/items/TRASHED1",
            "/users/1/items/CHILDOF1",
            "/users/1/items/GONEGONE",
        ]);
    });

    test("a trashed collection comes one by one too", async () => {
        const lib = server.library(1);
        lib.addCollection({ key: "COLLLIVE" });
        lib.addCollection({ key: "COLLTRSH", data: { deleted: true } });

        const fetched = await backend().collections(USER, [
            "COLLLIVE",
            "COLLTRSH",
        ]);

        expect(fetched.objects.map((o) => o.key).sort()).toEqual([
            "COLLLIVE",
            "COLLTRSH",
        ]);
        expect(fetched.version).toBe(lib.version);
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

    test("a request without an answer ends (B3)", async () => {
        vi.useFakeTimers();
        try {
            const hanging = backend({ fetch: () => new Promise(() => {}) });
            const failed = failure(hanging.itemVersions(USER, 0));
            await vi.advanceTimersByTimeAsync(120_000);
            expect(await failed).toMatchObject({
                code: ZotFlowErrorCode.NETWORK_ERROR,
                status: undefined,
            });
        } finally {
            vi.useRealTimers();
        }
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

    test("a written item comes back with its empty fields, as a fetched one does", async () => {
        const b = backend();

        const { response } = await b.writeItems(
            USER,
            [{ key: "AAAAAAAA", version: 0, itemType: "book", title: "t" }],
            server.library(1).version,
        );

        const echo = response.successful!["0"]!.data;
        expect(echo).toMatchObject({
            title: "t",
            extra: "",
            creators: [],
            tags: [],
            relations: {},
        });
        const { objects } = await b.items(USER, ["AAAAAAAA"], {
            csljson: false,
        });
        expect(echo).toEqual(objects[0]!.data);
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

describe("probeLocalZotero", () => {
    test("names the database and the signed-in user", async () => {
        server.library(1);

        expect(await probeLocalZotero(globalThis.fetch)).toEqual({
            serverID: SERVER,
            userID: 1,
        });
        expect(server.requests[0]!.headers.get("Zotero-Allowed-Request")).toBe(
            "1",
        );
    });

    test("no answer, the API off, no Local API at all", async () => {
        const refused = await failure(
            probeLocalZotero(() => Promise.reject(new TypeError("refused"))),
        );
        expect(refused.code).toBe(ZotFlowErrorCode.NETWORK_ERROR);
        expect(refused.message).toMatch(/Is it running/);

        server.failNext({
            pathIncludes: "/groups",
            status: 403,
            body: "Local API is not enabled",
        });
        const off = await failure(probeLocalZotero(globalThis.fetch));
        expect(off.code).toBe(ZotFlowErrorCode.CONFIG_MISSING);

        const old = await failure(
            probeLocalZotero(async () => new Response("", { status: 404 })),
        );
        expect(old.code).toBe(ZotFlowErrorCode.CONFIG_MISSING);
        expect(old.message).toMatch(/Zotero 7/);
    });
});

describe("authorizeLocal", () => {
    /** Zotero's authorize endpoint answering `status` with `body`. */
    function zotero(
        status: number,
        body: unknown,
        headers: Record<string, string> = {},
    ) {
        const calls: { url: string; init: RequestInit | undefined }[] = [];
        const fetch = (url: string, init?: RequestInit) => {
            calls.push({ url, init });
            return Promise.resolve(
                new Response(JSON.stringify(body), { status, headers }),
            );
        };
        return { fetch, calls };
    }

    test("sends the app name with the server ID", async () => {
        const z = zotero(200, { key: "K".repeat(32), remember: true });

        expect(await authorizeLocal(z.fetch, SERVER, "ZotFlow (V)")).toEqual({
            status: "granted",
            key: "K".repeat(32),
        });
        const [call] = z.calls;
        expect(call!.url).toBe("http://127.0.0.1:23119/api/local/authorize");
        expect(call!.init?.method).toBe("POST");
        const headers = new Headers(call!.init?.headers);
        expect(headers.get("Zotero-Server-ID")).toBe(SERVER);
        expect(headers.get("Zotero-Allowed-Request")).toBe("1");
        expect(JSON.parse(call!.init?.body as string)).toEqual({
            appName: "ZotFlow (V)",
        });
    });

    test("Allow gives a single-use key, which is not handed on", async () => {
        const answer = await authorizeLocal(
            zotero(200, { key: "ONCE", remember: false }).fetch,
            SERVER,
            "ZotFlow",
        );

        expect(answer).toEqual({ status: "single-use" });
    });

    test("Deny, and too many requests", async () => {
        expect(
            await authorizeLocal(
                zotero(403, { denied: true }).fetch,
                SERVER,
                "ZotFlow",
            ),
        ).toEqual({ status: "denied" });
        expect(
            await authorizeLocal(
                zotero(429, {}, { "Retry-After": "42" }).fetch,
                SERVER,
                "ZotFlow",
            ),
        ).toEqual({ status: "busy", retryAfterSeconds: 42 });
    });

    test("another database answers 412", async () => {
        const error = await failure(
            authorizeLocal(zotero(412, {}).fetch, "OLDSERVER", "ZotFlow"),
        );

        expect(error.code).toBe(ZotFlowErrorCode.SERVER_MISMATCH);
    });
});
