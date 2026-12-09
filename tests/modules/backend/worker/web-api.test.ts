/**
 * Verifying a Web API key through zotero-api-client, which calls the global
 * fetch (in the plugin, routed through the main thread).
 */
import { afterEach, describe, expect, test, vi } from "vitest";

import { createWebKeys } from "modules/connection/worker";
import { verifyWebKey, ZoteroWebApi } from "modules/backend/worker/web-api";
import { ZotFlowErrorCode } from "common/error";

const KEY = "SECRET-KEY";

function answer(status: number, body: unknown = {}) {
    const fetch = vi.fn(
        async () =>
            new Response(JSON.stringify(body), {
                status,
                headers: { "Content-Type": "application/json" },
            }),
    );
    vi.stubGlobal("fetch", fetch);
    return fetch;
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("verifyWebKey", () => {
    test("asks /keys/current with the key and returns what Zotero says", async () => {
        const fetch = answer(200, {
            key: KEY,
            userID: 7,
            username: "alice",
            displayName: "Alice",
            access: { user: { library: true } },
        });

        await expect(verifyWebKey(KEY)).resolves.toMatchObject({
            userID: 7,
            username: "alice",
        });

        const [url, init] = fetch.mock.calls[0] as unknown as [
            string,
            RequestInit,
        ];
        expect(new URL(url).pathname).toBe("/keys/current");
        expect(new Headers(init.headers).get("Zotero-API-Key")).toBe(KEY);
    });

    test.each([
        [403, ZotFlowErrorCode.AUTH_INVALID],
        [429, ZotFlowErrorCode.API_LIMIT],
        [503, ZotFlowErrorCode.NETWORK_ERROR],
    ])("maps %i to %s, without the key", async (status, code) => {
        answer(status);

        const error: unknown = await verifyWebKey(KEY).catch((e: unknown) => e);

        expect(error).toMatchObject({ code });
        expect(JSON.stringify(error) + String(error)).not.toContain(KEY);
    });

    test("keeps why Zotero refused, without the key", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(
                async () =>
                    new Response(`Too many authentication failures: ${KEY}`, {
                        status: 429,
                        headers: { "Retry-After": "60" },
                    }),
            ),
        );

        await expect(verifyWebKey(KEY)).rejects.toMatchObject({
            data: {
                status: 429,
                headers: { "retry-after": "60" },
                body: "Too many authentication failures: [API key]",
            },
        });
    });

    test("no answer is a network error", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => {
                throw new TypeError("Network request failed: offline");
            }),
        );

        await expect(verifyWebKey(KEY)).rejects.toMatchObject({
            code: ZotFlowErrorCode.NETWORK_ERROR,
        });
    });

    test("an empty key is not sent", async () => {
        const fetch = answer(200);

        await expect(verifyWebKey("")).rejects.toMatchObject({
            code: ZotFlowErrorCode.CONFIG_MISSING,
        });
        expect(fetch).not.toHaveBeenCalled();
    });
});

describe("the webKeys facade", () => {
    test("returns only the account", async () => {
        answer(200, { key: KEY, userID: 7, username: "alice", access: {} });

        await expect(createWebKeys().verify(KEY)).resolves.toEqual({
            userID: 7,
            username: "alice",
        });
    });
});

describe("ZoteroWebApi", () => {
    test("sends the key it was last given", async () => {
        const fetch = answer(200, []);
        const web = new ZoteroWebApi("K1");

        web.setKey("K2");
        await web.client.library("user", 7).collections().get();

        const [, init] = fetch.mock.calls[0] as unknown as [
            string,
            RequestInit,
        ];
        expect(new Headers(init.headers).get("Zotero-API-Key")).toBe("K2");
    });
});
