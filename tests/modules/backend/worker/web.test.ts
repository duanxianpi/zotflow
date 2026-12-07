/**
 * The Web backend: the Zotero Web API's answers as the facts the sync
 * engine reads, against the fake server at the HTTP layer.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { WebBackend, writeRefused } from "modules/backend/worker";
import { ZoteroWebApi } from "modules/backend/worker/web-api";
import { ZotFlowError, ZotFlowErrorCode } from "common/error";
import { createFakeZoteroServer } from "../../sync/fakes/zotero-server";

import type { FakeZoteroServer } from "../../sync/fakes/zotero-server";
import type { LibraryRef } from "modules/backend/worker";

const KEY = "TESTKEY";
const USER: LibraryRef = { type: "user", id: 1 };

let server: FakeZoteroServer;
let logs: {
    level: string;
    message: string;
    details?: Record<string, unknown>;
}[];
let sleeps: number[];
/** The time the backend sees; sleeping moves it. */
let clock: number;

function backend(apiKey = KEY): WebBackend {
    const api = new ZoteroWebApi(apiKey);
    return new WebBackend({
        client: () => api.client,
        log: (level, message, details) =>
            logs.push({ level, message, details }),
        sleep: (ms) => {
            sleeps.push(ms);
            clock += ms;
            return Promise.resolve();
        },
        now: () => clock,
    });
}

beforeEach(() => {
    server = createFakeZoteroServer({
        apiKey: KEY,
        userID: 1,
        joinedGroups: [7],
        username: "alice",
    });
    server.install();
    logs = [];
    sleeps = [];
    clock = Date.UTC(2026, 0, 1);
});

afterEach(() => server.restore());

describe("account", () => {
    test("asks for every group, page by page (A8)", async () => {
        server.account.groups = Array.from({ length: 230 }, (_, i) => i + 10);

        const { groups } = await backend().account();

        expect(groups.map((g) => g.id)).toEqual(server.account.groups);
        expect(
            server.requestsFor("/groups").map((r) => r.query.get("start")),
        ).toEqual(["0", "100", "200"]);
    });

    test.each([429, 503])(
        "asked not to wait, a %i fails at once and says when to try again",
        async (status) => {
            server.failNext({ status });
            const web = backend();

            const error = await failure(
                web.account(undefined, { wait: false }),
            );
            expect(error.code).toBe(ZotFlowErrorCode.API_LIMIT);
            expect(error.data).toMatchObject({
                status,
                retryAt: clock + 30_000,
            });

            // Until then nothing is sent; a caller that may wait does.
            const sent = server.requests.length;
            await failure(web.account(undefined, { wait: false }));
            expect(server.requests.length).toBe(sent);
            expect(sleeps).toEqual([]);

            await web.account();
            expect(sleeps).toEqual([30_000]);
        },
    );
});

/** The ZotFlowError a rejection carries. */
async function failure(promise: Promise<unknown>): Promise<ZotFlowError> {
    const error = await promise.then(
        () => undefined,
        (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ZotFlowError);
    return error as ZotFlowError;
}

describe("whether a failed write may have landed", () => {
    const write = () =>
        backend().writeItems(USER, [{ key: "AAAAAAAA", version: 0 }], 0);

    test.each([
        [400, true],
        [403, true],
        [412, true],
        [500, false],
        [502, false],
        [504, false],
    ])("%i: refused %s", async (status, refused) => {
        server.failNext({ method: "POST", status });
        expect(writeRefused(await failure(write()))).toBe(refused);
    });

    test("no answer, or one sent again after a 503, leaves it open", async () => {
        server.failNext({ method: "POST", networkError: true });
        expect(writeRefused(await failure(write()))).toBe(false);

        server.failNext({ method: "POST", status: 503 });
        server.failNext({ method: "POST", status: 412 });
        const error = await failure(write());
        expect(error.data).toMatchObject({ status: 412, resent: true });
        expect(writeRefused(error)).toBe(false);
    });

    test("a 429 was not handled: the refusal after it counts", async () => {
        server.failNext({ method: "POST", status: 429 });
        server.failNext({ method: "POST", status: 412 });
        expect(writeRefused(await failure(write()))).toBe(true);
    });

    test("a 403 on a write is about the library, not the key", async () => {
        server.failNext({ method: "POST", status: 403 });
        expect((await failure(write())).message).toContain(
            "does not allow changes to this library",
        );
    });
});

describe("reading", () => {
    test("lists item versions with the library version, since a cursor", async () => {
        const lib = server.library(1);
        lib.addItem({ key: "AAAAAAAA" });
        const cursor = lib.version;
        lib.addItem({ key: "BBBBBBBB" });

        const all = await backend().itemVersions(USER, 0);
        const since = await backend().itemVersions(USER, cursor);

        expect(all.version).toBe(lib.version);
        expect(Object.keys(all.versions).sort()).toEqual([
            "AAAAAAAA",
            "BBBBBBBB",
        ]);
        expect(Object.keys(since.versions)).toEqual(["BBBBBBBB"]);
        const [first] = server.requestsFor("/items");
        expect(first!.query.get("since")).toBeNull();
        expect(first!.query.get("includeTrashed")).toBe("true");
    });

    test("fetches items by key, with CSL-JSON only when asked", async () => {
        server.library(1).addItem({
            key: "AAAAAAAA",
            data: { itemType: "book", title: "T" },
            csljson: { title: "T" },
        });

        const plain = await backend().items(USER, ["AAAAAAAA"], {
            csljson: false,
        });
        const withCsl = await backend().items(USER, ["AAAAAAAA"], {
            csljson: true,
        });

        expect(plain.objects.map((o) => o.key)).toEqual(["AAAAAAAA"]);
        expect(plain.version).toBe(server.library(1).version);
        const [first, second] = server
            .requestsFor("/items")
            .filter((r) => r.query.has("itemKey"));
        expect(first!.query.get("include")).toBeNull();
        expect(second!.query.get("include")).toBe("data,csljson");
        expect(withCsl.objects[0]).toHaveProperty("csljson");
    });

    test("lists collections and fetches them by key", async () => {
        server
            .library(1)
            .addCollection({ key: "CCCCCCCC", data: { name: "C" } });

        const listing = await backend().collectionVersions(USER, 0);
        const fetched = await backend().collections(USER, ["CCCCCCCC"]);

        expect(Object.keys(listing.versions)).toEqual(["CCCCCCCC"]);
        expect(fetched.objects.map((c) => c.key)).toEqual(["CCCCCCCC"]);
    });

    test("reports deletions since a version", async () => {
        const lib = server.library(1);
        lib.addItem({ key: "AAAAAAAA" });
        lib.addCollection({ key: "CCCCCCCC" });
        const cursor = lib.version;
        lib.deleteItem("AAAAAAAA");
        lib.deleteCollection("CCCCCCCC");

        const deleted = await backend().deleted(USER, cursor);

        expect(deleted).toEqual({
            version: lib.version,
            items: ["AAAAAAAA"],
            collections: ["CCCCCCCC"],
        });
    });

    test("reads the account: identity, access and groups", async () => {
        const account = await backend().account();

        expect(account).toMatchObject({ userID: 1, username: "alice" });
        expect(account.groups.map((g) => g.id)).toEqual([7]);
        expect(account.access).toBeDefined();
    });
});

describe("writing", () => {
    test("uploads with the precondition and answers with the new version", async () => {
        const lib = server.library(1);
        const before = lib.version;

        const { version, response } = await backend().writeItems(
            USER,
            [{ key: "AAAAAAAA", version: 0, itemType: "note", note: "n" }],
            before,
        );

        expect(version).toBe(lib.version);
        expect(response.successful?.["0"]?.key).toBe("AAAAAAAA");
        const [post] = server
            .requestsFor("/items")
            .filter((r) => r.method === "POST");
        expect(post!.headers.get("If-Unmodified-Since-Version")).toBe(
            String(before),
        );
    });

    test("a changed library fails with status 412 in the error's data", async () => {
        const lib = server.library(1);
        const stale = lib.version;
        lib.addItem({ key: "BBBBBBBB" });

        const failure = await backend()
            .writeItems(USER, [{ key: "AAAAAAAA", version: 0 }], stale)
            .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(ZotFlowError);
        expect((failure as ZotFlowError).data).toEqual({ status: 412 });
    });

    test("deletes with the precondition", async () => {
        const lib = server.library(1);
        lib.addItem({ key: "AAAAAAAA" });

        const { version } = await backend().deleteItems(
            USER,
            ["AAAAAAAA"],
            lib.version,
        );

        expect(version).toBe(lib.version);
        expect(lib.items.has("AAAAAAAA")).toBe(false);
    });
});

describe("failures", () => {
    test("waits out a 429 with the server's delay, then answers", async () => {
        server.failNext({ status: 429, headers: { "Retry-After": "7" } });

        await backend().itemVersions(USER, 0);

        expect(sleeps).toEqual([7000]);
        expect(logs).toMatchObject([
            {
                level: "warn",
                message: "Zotero asked to slow down (429); waiting 7s",
            },
        ]);
    });

    test("uses Zotero's own delays when the server gives none, then gives up", async () => {
        for (let i = 0; i < 4; i++) server.failNext({ status: 503 });

        await expect(backend().itemVersions(USER, 0)).rejects.toMatchObject({
            data: { status: 503 },
        });
        expect(sleeps).toEqual([30_000, 60_000, 300_000]);
        expect(logs.map((l) => l.message)).toEqual([
            "Zotero asked to slow down (503); waiting 30s (it gave no delay)",
            "Zotero asked to slow down (503); waiting 60s (it gave no delay)",
            "Zotero asked to slow down (503); waiting 300s (it gave no delay)",
            "Zotero still asks to slow down (503); giving up",
        ]);
    });

    test("logs what Zotero answered to a 429, never the API key", async () => {
        server.failNext({
            status: 429,
            headers: { "X-Reason": `limit of ${KEY}`, "Set-Cookie": "id=1" },
            body: `Too many requests for ${KEY}. ${"x".repeat(2000)}`,
        });

        await backend().itemVersions(USER, 0);

        const { details } = logs[0]!;
        expect(details).toMatchObject({
            headers: { "x-reason": "limit of [API key]" },
        });
        expect(details!.body).toContain("Too many requests for [API key].");
        expect(details!.body).toHaveLength(1000);
        expect(JSON.stringify(logs)).not.toContain(KEY);
        expect(JSON.stringify(logs)).not.toContain("id=1");
    });

    test("a rejected key is AUTH_INVALID and the error does not carry the key", async () => {
        const failure = (await backend("WRONGKEY")
            .itemVersions(USER, 0)
            .catch((error: unknown) => error)) as ZotFlowError;

        expect(failure.code).toBe(ZotFlowErrorCode.AUTH_INVALID);
        expect(JSON.stringify(failure)).not.toContain("WRONGKEY");
        expect(failure.cause).toBeUndefined();
    });

    test("no answer is a NETWORK_ERROR without a status", async () => {
        server.failNext({ networkError: true });

        const failure = (await backend()
            .itemVersions(USER, 0)
            .catch((error: unknown) => error)) as ZotFlowError;

        expect(failure.code).toBe(ZotFlowErrorCode.NETWORK_ERROR);
        expect(failure.data).toBeUndefined();
    });

    test("a Backoff on a success holds back the next request only (B8)", async () => {
        const real = globalThis.fetch;
        let asked = false;
        globalThis.fetch = async (input, init) => {
            const answer = await real(input, init);
            if (asked) return answer;
            asked = true;
            const headers = new Headers(answer.headers);
            headers.set("Backoff", "30");
            return new Response(await answer.text(), { headers });
        };
        const web = backend();

        await web.itemVersions(USER, 0);
        expect(sleeps).toEqual([]);
        clock += 10_000;
        await web.itemVersions(USER, 0);
        await web.itemVersions(USER, 0);

        expect(sleeps).toEqual([20_000]);
    });

    test("a wait too long to sit through says when to try again (B8)", async () => {
        server.failNext({
            method: "POST",
            status: 429,
            headers: { "Retry-After": "86400" },
        });
        const web = backend();
        const write = () => web.writeItems(USER, [{ key: "AAAAAAAA" }], 0);

        const error = await failure(write());
        expect(error.code).toBe(ZotFlowErrorCode.API_LIMIT);
        expect(error.message).toMatch(/Try again after Jan [12], 2026/);
        expect(writeRefused(error)).toBe(true);

        // Until then nothing is sent.
        const sent = server.requests.length;
        expect(writeRefused(await failure(write()))).toBe(true);
        expect(server.requests.length).toBe(sent);
        expect(sleeps).toEqual([]);

        clock += 86_400_000;
        await web.itemVersions(USER, 0);
        expect(server.requests.length).toBe(sent + 1);
    });

    test("a 503 that asks for too long leaves the write open", async () => {
        server.failNext({
            method: "POST",
            status: 503,
            headers: { "Retry-After": "86400" },
        });
        const error = await failure(backend().writeItems(USER, [{}], 0));
        expect(writeRefused(error)).toBe(false);
    });

    test("a request without an answer ends, and may have landed (B3)", async () => {
        vi.useFakeTimers();
        try {
            globalThis.fetch = () => new Promise(() => {});
            const failed = failure(backend().writeItems(USER, [{}], 0));
            await vi.advanceTimersByTimeAsync(120_000);
            const error = await failed;
            expect(error.code).toBe(ZotFlowErrorCode.NETWORK_ERROR);
            expect(error.message).toBe(
                "Uploading items: No answer within 120 seconds",
            );
            expect(writeRefused(error)).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    test("an abort during a wait stops the request", async () => {
        const controller = new AbortController();
        server.failNext({ status: 429 });
        const api = new ZoteroWebApi(KEY);
        const aborting = new WebBackend({
            client: () => api.client,
            log: () => {},
            sleep: vi.fn(() => {
                controller.abort();
                return Promise.reject(new Error("Aborted"));
            }),
        });

        await expect(
            aborting.itemVersions(USER, 0, controller.signal),
        ).rejects.toThrow("Aborted");
    });
});
