import { describe, expect, it, vi } from "vitest";

import { createHostFetch, installGlobalFetch } from "app/worker/fetch";

import type { NetHost, NetRequest, NetResponse } from "app/contracts/hosts";

function fakeNet(response: Partial<NetResponse> = {}) {
    const request = vi.fn<(r: NetRequest) => Promise<NetResponse>>(
        async () => ({
            status: 200,
            headers: {},
            body: new ArrayBuffer(0),
            ...response,
        }),
    );
    return { net: { request } satisfies NetHost, request };
}

describe("createHostFetch", () => {
    it("sends every header value as a string", async () => {
        const { net, request } = fakeNet();

        await createHostFetch(net)("https://x.test/", {
            headers: [["If-Unmodified-Since-Version", String(12)]],
        });
        await createHostFetch(net)("https://x.test/", {
            headers: { "Zotero-API-Version": 3 } as unknown as HeadersInit,
        });

        expect(request.mock.calls.map(([r]) => r.headers)).toEqual([
            { "if-unmodified-since-version": "12" },
            { "zotero-api-version": "3" },
        ]);
    });

    it("defaults to GET and sends no body for none", async () => {
        const { net, request } = fakeNet();

        await createHostFetch(net)("https://x.test/");

        expect(request).toHaveBeenCalledWith({
            url: "https://x.test/",
            method: "GET",
            headers: {},
        });
    });

    it("sends only the viewed bytes of a typed array", async () => {
        const { net, request } = fakeNet();
        const bytes = new Uint8Array([9, 1, 2, 3, 9]).subarray(1, 4);

        await createHostFetch(net)("https://x.test/", {
            method: "PUT",
            body: bytes,
        });

        const body = request.mock.calls[0]?.[0].body;
        expect(body).toBeInstanceOf(ArrayBuffer);
        expect([...new Uint8Array(body as ArrayBuffer)]).toEqual([1, 2, 3]);
    });

    it("answers a status that has no body without one", async () => {
        const { net } = fakeNet({
            status: 304,
            headers: { "last-modified-version": "5" },
        });

        const response = await createHostFetch(net)("https://x.test/");

        expect(response.status).toBe(304);
        expect(response.body).toBeNull();
        expect(response.headers.get("Last-Modified-Version")).toBe("5");
    });

    it("refuses a body it cannot send", async () => {
        const { net, request } = fakeNet();

        await expect(
            createHostFetch(net)("https://x.test/", {
                method: "POST",
                body: new FormData(),
            }),
        ).rejects.toThrow(TypeError);
        expect(request).not.toHaveBeenCalled();
    });
});

describe("installGlobalFetch", () => {
    it("routes the global through the host fetch and puts it back", async () => {
        const original = vi.fn();
        const scope: { fetch: unknown } = { fetch: original };
        const hostFetch = vi.fn(async () => new Response("ok"));

        const restore = installGlobalFetch(scope, hostFetch);
        await (scope.fetch as typeof fetch)(new URL("https://x.test/a"), {
            method: "HEAD",
        });
        restore();

        expect(hostFetch).toHaveBeenCalledWith("https://x.test/a", {
            method: "HEAD",
        });
        expect(scope.fetch).toBe(original);
    });
});
