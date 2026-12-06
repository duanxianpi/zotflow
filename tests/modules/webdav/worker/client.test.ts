/**
 * The WebDAV client: downloading Zotero attachments from a user's own
 * server, over a fetch it is handed (in the plugin, the main thread's
 * requestUrl). Carried over from 1.x's WebDavService tests.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import SparkMD5 from "spark-md5";

import { ZotFlowErrorCode } from "common/error";
import { createWebDavFacade, WebDavClient } from "modules/webdav/worker";
import { verifyWebDav } from "modules/webdav/worker/client";

import type { WebDavCredentials } from "modules/webdav/contracts/credentials";

const URL_BASE = "https://dav.example.com/zotero";
const USER = "alice";
const PASS = "s3cret";
const CREDENTIALS: WebDavCredentials = {
    url: URL_BASE,
    user: USER,
    password: PASS,
};

/** Basic-auth header for the configured credentials. */
const EXPECTED_AUTH = `Basic ${btoa(`${USER}:${PASS}`)}`;

interface FetchCall {
    url: string;
    method: string;
    headers: Headers;
}

interface MockResponse {
    status: number;
    body: ArrayBuffer;
    contentLength: string | null;
    wwwAuthenticate: string | null;
}

let calls: FetchCall[];
let response: MockResponse;
let queue: MockResponse[];
let fetchThrows: Error | null;
let logs: { level: string; message: string; details?: unknown }[];

function mockResponse(
    status: number,
    overrides: Partial<MockResponse> = {},
): MockResponse {
    return { ...response, status, ...overrides };
}

const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({
        url,
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers),
    });
    if (fetchThrows) throw fetchThrows;
    const current = queue.shift() ?? response;
    const headers = new Headers();
    if (current.contentLength !== null) {
        headers.set("content-length", current.contentLength);
    }
    if (current.wwwAuthenticate !== null) {
        headers.set("www-authenticate", current.wwwAuthenticate);
    }
    const empty = current.status === 204 || current.status === 304;
    return new Response(empty ? null : current.body, {
        status: current.status,
        headers,
    });
});

const log = (level: string, message: string, details?: unknown) => {
    logs.push({ level, message, details });
};

function client(credentials: WebDavCredentials = CREDENTIALS) {
    return new WebDavClient(credentials, fetch, log);
}

function digestParameter(header: string, name: string): string | null {
    const match = new RegExp(`${name}=(?:"([^"]*)"|([^,\\s]+))`, "i").exec(
        header,
    );
    return match?.[1] ?? match?.[2] ?? null;
}

const auth = (i: number) => calls[i]?.headers.get("Authorization") ?? "";

beforeEach(() => {
    calls = [];
    logs = [];
    fetchThrows = null;
    queue = [];
    response = {
        status: 200,
        body: new Uint8Array([1, 2, 3]).buffer,
        contentLength: "3",
        wwwAuthenticate: null,
    };
});

describe("URL construction", () => {
    it("joins base and path with exactly one slash", async () => {
        await client().downloadFile("ABCD1234.zip");

        expect(calls[0]?.url).toBe(`${URL_BASE}/ABCD1234.zip`);
    });

    it("does not double the slash when the base already ends in one", async () => {
        await client({ ...CREDENTIALS, url: `${URL_BASE}/` }).downloadFile(
            "ABCD1234.zip",
        );

        expect(calls[0]?.url).toBe(`${URL_BASE}/ABCD1234.zip`);
    });

    it("does not double the slash when the path starts with one", async () => {
        await client().downloadFile("/ABCD1234.zip");

        expect(calls[0]?.url).toBe(`${URL_BASE}/ABCD1234.zip`);
    });

    it("sends basic auth built from the credentials", async () => {
        await client().downloadFile("a.zip");

        expect(auth(0)).toBe(EXPECTED_AUTH);
    });

    it("encodes non-ASCII credentials as UTF-8", async () => {
        await client({ ...CREDENTIALS, user: "用户" }).downloadFile("a.zip");

        const bytes = new TextEncoder().encode(`用户:${PASS}`);
        expect(auth(0)).toBe(`Basic ${btoa(String.fromCharCode(...bytes))}`);
    });
});

describe("downloadFile", () => {
    it("returns the body on success, and logs it for the activity centre", async () => {
        response.body = new Uint8Array([7, 8, 9]).buffer;

        const buffer = await client().downloadFile("a.zip");

        expect([...new Uint8Array(buffer)]).toEqual([7, 8, 9]);
        expect(logs).toContainEqual(
            expect.objectContaining({
                level: "debug",
                details: expect.objectContaining({ bytes: 3 }),
            }),
        );
    });

    it.each([401, 403])(
        "reports %s as an auth failure, not a generic one",
        async (status) => {
            // The password is wrong, not "something went wrong": the two
            // have different fixes.
            response = mockResponse(status);

            await expect(client().downloadFile("a.zip")).rejects.toMatchObject({
                code: ZotFlowErrorCode.AUTH_INVALID,
                data: { status },
            });
        },
    );

    it("reports 404 as a missing file", async () => {
        // Ordinary when Zotero's index is ahead of what was uploaded.
        response = mockResponse(404);

        await expect(client().downloadFile("a.zip")).rejects.toMatchObject({
            code: ZotFlowErrorCode.RESOURCE_MISSING,
        });
    });

    it("reports any other status with the status in the message", async () => {
        response = mockResponse(507);

        await expect(client().downloadFile("a.zip")).rejects.toMatchObject({
            code: ZotFlowErrorCode.NETWORK_ERROR,
            message: expect.stringContaining("507"),
        });
    });

    it("wraps a transport failure rather than leaking it", async () => {
        fetchThrows = new TypeError("ECONNREFUSED");

        await expect(client().downloadFile("a.zip")).rejects.toMatchObject({
            code: ZotFlowErrorCode.NETWORK_ERROR,
            message: expect.stringContaining("ECONNREFUSED"),
        });
    });
});

describe("Digest authentication", () => {
    const firstChallenge =
        'Basic realm="fallback", Digest realm="dav", qop="auth, auth-int", nonce="first", opaque="opaque-1", algorithm=MD5';

    it("answers a Digest challenge and retries the request once", async () => {
        queue.push(
            mockResponse(401, { wwwAuthenticate: firstChallenge }),
            mockResponse(200),
        );

        await client().downloadFile("folder/中文.zip?version=1");

        expect(calls).toHaveLength(2);
        expect(auth(0)).toBe(EXPECTED_AUTH);
        const authorization = auth(1);
        expect(authorization).toMatch(/^Digest /);
        expect(digestParameter(authorization, "realm")).toBe("dav");
        expect(digestParameter(authorization, "nonce")).toBe("first");
        expect(digestParameter(authorization, "opaque")).toBe("opaque-1");
        expect(digestParameter(authorization, "uri")).toBe(
            "/zotero/folder/%E4%B8%AD%E6%96%87.zip?version=1",
        );
        expect(digestParameter(authorization, "qop")).toBe("auth");
        expect(digestParameter(authorization, "nc")).toBe("00000001");

        const cnonce = digestParameter(authorization, "cnonce") ?? "";
        const ha1 = SparkMD5.hash(`${USER}:dav:${PASS}`);
        const ha2 = SparkMD5.hash(
            "GET:/zotero/folder/%E4%B8%AD%E6%96%87.zip?version=1",
        );
        expect(digestParameter(authorization, "response")).toBe(
            SparkMD5.hash(`${ha1}:first:00000001:${cnonce}:auth:${ha2}`),
        );
    });

    it("reuses a challenge, then refreshes an expired nonce on 401", async () => {
        const dav = client();
        queue.push(
            mockResponse(401, { wwwAuthenticate: firstChallenge }),
            mockResponse(200),
        );
        await dav.downloadFile("a.zip");

        queue.push(
            mockResponse(401, {
                wwwAuthenticate:
                    'Digest realm="dav", nonce="fresh", algorithm=MD5, stale=true, qop="auth"',
            }),
            mockResponse(200, { contentLength: "3" }),
        );
        await dav.getContentLength("a.zip");

        expect(calls).toHaveLength(4);
        expect(digestParameter(auth(1), "nonce")).toBe("first");
        expect(digestParameter(auth(2), "nonce")).toBe("first");
        expect(digestParameter(auth(2), "nc")).toBe("00000002");
        expect(digestParameter(auth(3), "nonce")).toBe("fresh");
        expect(digestParameter(auth(3), "nc")).toBe("00000001");
        expect(logs).toContainEqual(
            expect.objectContaining({
                message: "WebDAV Digest challenge adopted",
                details: expect.objectContaining({ stale: true }),
            }),
        );
    });

    it("stops after one rejected Digest retry", async () => {
        queue.push(
            mockResponse(401, { wwwAuthenticate: firstChallenge }),
            mockResponse(401, { wwwAuthenticate: firstChallenge }),
        );

        await expect(client().downloadFile("a.zip")).rejects.toMatchObject({
            code: ZotFlowErrorCode.AUTH_INVALID,
        });
        expect(calls).toHaveLength(2);
    });

    it("does not retry an unsupported Digest algorithm", async () => {
        response = mockResponse(401, {
            wwwAuthenticate:
                'Digest realm="dav", nonce="sha", algorithm=SHA-256, qop="auth"',
        });

        await expect(client().downloadFile("a.zip")).rejects.toMatchObject({
            code: ZotFlowErrorCode.AUTH_INVALID,
        });
        expect(calls).toHaveLength(1);
    });

    it("supports MD5-sess without qop", async () => {
        queue.push(
            mockResponse(401, {
                wwwAuthenticate:
                    'Digest realm="dav", nonce="session", algorithm=MD5-sess',
            }),
            mockResponse(207),
        );

        await verifyWebDav(CREDENTIALS, fetch, log);

        const authorization = auth(1);
        const cnonce = digestParameter(authorization, "cnonce") ?? "";
        const baseHa1 = SparkMD5.hash(`${USER}:dav:${PASS}`);
        const ha1 = SparkMD5.hash(`${baseHa1}:session:${cnonce}`);
        const ha2 = SparkMD5.hash("PROPFIND:/zotero/");
        expect(digestParameter(authorization, "algorithm")).toBe("MD5-sess");
        expect(digestParameter(authorization, "qop")).toBeNull();
        expect(digestParameter(authorization, "nc")).toBeNull();
        expect(digestParameter(authorization, "response")).toBe(
            SparkMD5.hash(`${ha1}:session:${ha2}`),
        );
    });

    it("answers a new server with Basic, not the old server's Digest", async () => {
        const dav = client();
        queue.push(
            mockResponse(401, { wwwAuthenticate: firstChallenge }),
            mockResponse(200),
        );
        await dav.downloadFile("a.zip");

        dav.update({ ...CREDENTIALS, url: "https://other.example.com/dav" });
        await dav.downloadFile("b.zip");

        expect(auth(2)).toBe(EXPECTED_AUTH);
    });

    it("drops a cached challenge when the credentials change", async () => {
        const dav = client();
        queue.push(
            mockResponse(401, { wwwAuthenticate: firstChallenge }),
            mockResponse(200),
        );
        await dav.downloadFile("a.zip");

        dav.update({ ...CREDENTIALS, password: "replacement" });
        await dav.downloadFile("b.zip");

        expect(auth(2)).toBe(`Basic ${btoa(`${USER}:replacement`)}`);
    });

    it("keeps a cached challenge when the same credentials come again", async () => {
        const dav = client();
        queue.push(
            mockResponse(401, { wwwAuthenticate: firstChallenge }),
            mockResponse(200),
        );
        await dav.downloadFile("a.zip");

        dav.update({ ...CREDENTIALS });
        await dav.downloadFile("b.zip");

        expect(auth(2)).toMatch(/^Digest /);
    });
});

describe("getContentLength", () => {
    it("issues a HEAD, not a GET", async () => {
        // To learn the size without pulling the bytes: the Android
        // out-of-memory guard's only input.
        await client().getContentLength("a.zip");

        expect(calls[0]?.method).toBe("HEAD");
    });

    it("returns the advertised length", async () => {
        response.contentLength = "1048576";

        expect(await client().getContentLength("a.zip")).toBe(1048576);
    });

    it("returns null when the server omits the header", async () => {
        // Not an error: plenty of WebDAV servers omit Content-Length on HEAD,
        // and the caller falls back rather than refuse the download.
        response.contentLength = null;
        response.body = new ArrayBuffer(0);

        expect(await client().getContentLength("a.zip")).toBeNull();
    });

    it("returns null when the header is not a number", async () => {
        response.contentLength = "chunked";

        expect(await client().getContentLength("a.zip")).toBeNull();
    });

    it("throws on a non-success status rather than reporting null", async () => {
        // Null would read as "the server did not say", which has another
        // fallback than a failed request.
        response = mockResponse(404);

        await expect(client().getContentLength("a.zip")).rejects.toMatchObject({
            message: expect.stringContaining("404"),
        });
    });

    it("throws when the request fails outright", async () => {
        fetchThrows = new TypeError("ECONNREFUSED");

        await expect(client().getContentLength("a.zip")).rejects.toMatchObject({
            code: ZotFlowErrorCode.NETWORK_ERROR,
        });
    });

    it("sends the same auth as a download", async () => {
        await client().getContentLength("a.zip");

        expect(auth(0)).toBe(EXPECTED_AUTH);
    });
});

describe("verifyWebDav", () => {
    it.each([
        ["no URL", { url: "" }],
        ["no user", { user: "" }],
        ["no password", { password: "" }],
    ])("refuses to check with %s", async (_label, patch) => {
        await expect(
            verifyWebDav({ ...CREDENTIALS, ...patch }, fetch, log),
        ).rejects.toMatchObject({ code: ZotFlowErrorCode.CONFIG_MISSING });
        expect(calls).toEqual([]);
    });

    it("refuses what is not a URL", async () => {
        await expect(
            verifyWebDav(
                { ...CREDENTIALS, url: "dav.example.com" },
                fetch,
                log,
            ),
        ).rejects.toMatchObject({ code: ZotFlowErrorCode.CONFIG_MISSING });
        expect(calls).toEqual([]);
    });

    it("probes the folder with PROPFIND at depth 0", async () => {
        // A GET would pull a directory listing; PROPFIND Depth: 0 asks only
        // whether the folder is reachable.
        await verifyWebDav(CREDENTIALS, fetch, log);

        expect(calls[0]?.url).toBe(`${URL_BASE}/`);
        expect(calls[0]?.method).toBe("PROPFIND");
        expect(calls[0]?.headers.get("Depth")).toBe("0");
        expect(auth(0)).toBe(EXPECTED_AUTH);
    });

    it.each([200, 201, 207])("accepts %s as reachable", async (status) => {
        response = mockResponse(status);

        await expect(
            verifyWebDav(CREDENTIALS, fetch, log),
        ).resolves.toBeUndefined();
    });

    it.each([
        [401, ZotFlowErrorCode.AUTH_INVALID],
        [403, ZotFlowErrorCode.AUTH_INVALID],
        // Distinct, since the path may just be wrong.
        [404, ZotFlowErrorCode.RESOURCE_MISSING],
        [500, ZotFlowErrorCode.NETWORK_ERROR],
    ])("reports %s as %s", async (status, code) => {
        response = mockResponse(status);

        await expect(
            verifyWebDav(CREDENTIALS, fetch, log),
        ).rejects.toMatchObject({ code, data: { status } });
    });

    it("wraps a transport failure", async () => {
        fetchThrows = new TypeError("ECONNREFUSED");

        await expect(
            verifyWebDav(CREDENTIALS, fetch, log),
        ).rejects.toMatchObject({ code: ZotFlowErrorCode.NETWORK_ERROR });
    });

    it("is the global facade's verify", async () => {
        await createWebDavFacade(fetch, log).verify({
            ...CREDENTIALS,
            user: "bob",
            password: "other",
        });

        expect(auth(0)).toBe(`Basic ${btoa("bob:other")}`);
    });
});
