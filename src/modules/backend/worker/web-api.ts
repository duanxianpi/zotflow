import api from "zotero-api-client";

import {
    answerForLog,
    errorStatus,
    REQUEST_TIMEOUT_MS,
    webApiError,
} from "modules/backend/worker/http";
import { ZotFlowError, ZotFlowErrorCode } from "common/error";
import { waitAtMost } from "common/timers";

import type { ApiChain } from "zotero-api-client";
import type { ZoteroKey } from "common/zotero/api";

const CONTEXT = "ZoteroWebApi";

type ApiFactory = typeof api;

/** The CommonJS build exposes the factory as `default` under esbuild. */
const createApi: ApiFactory =
    typeof api === "function"
        ? api
        : (api as unknown as { default: ApiFactory }).default;

/**
 * The Zotero Web API (zotero-api-client) for one key. The client calls the
 * worker's global fetch, which the app routes through the main thread.
 */
export class ZoteroWebApi {
    private chain: ApiChain;

    constructor(apiKey: string) {
        this.chain = createApi(apiKey);
    }

    /** The client, for building requests; holds the current key. */
    get client(): ApiChain {
        return this.chain;
    }

    /** Use another key of the same account. */
    setKey(apiKey: string): void {
        this.chain = createApi(apiKey);
    }
}

/**
 * Ask Zotero whose key `apiKey` is and what it may do (`GET /keys/current`).
 * Rejects with AUTH_INVALID when Zotero does not accept it. The error has
 * Zotero's answer, if there was one: why it refused is only in there.
 */
export async function verifyWebKey(apiKey: string): Promise<ZoteroKey> {
    if (apiKey === "") {
        throw new ZotFlowError(
            ZotFlowErrorCode.CONFIG_MISSING,
            CONTEXT,
            "No API key to verify",
        );
    }
    try {
        const response = await waitAtMost(
            createApi(apiKey).verifyKeyAccess().get(),
            { ms: REQUEST_TIMEOUT_MS },
        );
        return response.getData() as ZoteroKey;
    } catch (error) {
        const failure = webApiError(
            error,
            CONTEXT,
            "Verifying the API key failed",
        );
        if (errorStatus(error) !== 0) {
            failure.data = { ...failure.data, ...answerForLog(error) };
        }
        throw failure;
    }
}
