import type { NetHost, NetResponse } from "app/contracts/hosts";
import type { HostFetch } from "app/worker/runtime";

/** Statuses whose response must not carry a body (`new Response` throws). */
const NULL_BODY = new Set([101, 103, 204, 205, 304]);

/**
 * `fetch` over the main thread's `NetHost`. It behaves as `fetch` does for
 * what the worker's code sends: every status resolves, and a request that
 * got no answer rejects with a TypeError.
 */
export function createHostFetch(net: NetHost): HostFetch {
    return async (url, init) => {
        // Through `Headers`, so every value is a string: zotero-api-client
        // sets version headers as numbers, and requestUrl on iOS silently
        // drops other values (an upload would lose If-Unmodified-Since-Version).
        const headers: Record<string, string> = {};
        new Headers(init?.headers).forEach((value, name) => {
            headers[name] = value;
        });
        const body = await requestBody(init?.body);
        let response: NetResponse;
        try {
            response = await net.request({
                url,
                method: init?.method ?? "GET",
                headers,
                ...(body === undefined ? {} : { body }),
            });
        } catch (error) {
            throw new TypeError(
                `Network request failed: ${error instanceof Error ? error.message : String(error)}`,
            );
        }
        const empty =
            NULL_BODY.has(response.status) || response.body.byteLength === 0;
        return new Response(empty ? null : response.body, {
            status: response.status,
            headers: new Headers(response.headers),
        });
    };
}

/**
 * Replace the worker's global `fetch` for code that cannot be handed one:
 * zotero-api-client calls the global. Returns a function that puts the
 * original back.
 */
export function installGlobalFetch(
    scope: { fetch: unknown },
    fetch: HostFetch,
): () => void {
    const original = scope.fetch;
    scope.fetch = (input: string | URL, init?: RequestInit) =>
        fetch(typeof input === "string" ? input : input.href, init);
    return () => {
        scope.fetch = original;
    };
}

async function requestBody(
    body: BodyInit | null | undefined,
): Promise<string | ArrayBuffer | undefined> {
    if (body === undefined || body === null) return undefined;
    if (typeof body === "string" || body instanceof ArrayBuffer) return body;
    if (ArrayBuffer.isView(body)) {
        const view = new Uint8Array(
            body.buffer,
            body.byteOffset,
            body.byteLength,
        );
        return view.slice().buffer;
    }
    if (body instanceof Blob) return body.arrayBuffer();
    if (body instanceof URLSearchParams) return body.toString();
    throw new TypeError("This request body cannot be sent through NetHost");
}
