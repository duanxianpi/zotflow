import * as Comlink from "comlink";

import { errorMessage, ZotFlowError, ZotFlowErrorCode } from "common/error";

import type { RequestUrlParam } from "obsidian";
import type { NetHost, NetResponse } from "app/contracts/hosts";

/** What `NetHost` needs of Obsidian's `requestUrl`. */
export type RequestUrl = (request: RequestUrlParam) => Promise<{
    status: number;
    headers: Record<string, string>;
    arrayBuffer: ArrayBuffer;
}>;

/**
 * The worker's network (architecture decision 4): `requestUrl`, which has
 * no CORS limits and works on mobile. Every status resolves; the body
 * crosses to the worker without a copy.
 */
export function createNetHost(requestUrl: RequestUrl): NetHost {
    return {
        async request(request): Promise<NetResponse> {
            const headers = { ...request.headers };
            // requestUrl takes the content type apart from the headers.
            let contentType: string | undefined;
            for (const name of Object.keys(headers)) {
                if (name.toLowerCase() === "content-type") {
                    contentType = headers[name];
                    delete headers[name];
                }
            }
            let response: Awaited<ReturnType<RequestUrl>>;
            try {
                response = await requestUrl({
                    url: request.url,
                    method: request.method,
                    headers,
                    ...(contentType === undefined ? {} : { contentType }),
                    ...(request.body === undefined
                        ? {}
                        : { body: request.body }),
                    throw: false,
                });
            } catch (error) {
                throw new ZotFlowError(
                    ZotFlowErrorCode.NETWORK_ERROR,
                    "NetHost",
                    `${request.method} ${new URL(request.url).host} got no answer: ${errorMessage(error)}`,
                );
            }
            const body = response.arrayBuffer;
            return Comlink.transfer(
                { status: response.status, headers: response.headers, body },
                [body],
            );
        },
    };
}
