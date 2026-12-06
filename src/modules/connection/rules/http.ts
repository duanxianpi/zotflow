import { errorMessage, ZotFlowError, ZotFlowErrorCode } from "common/error";

/**
 * The HTTP status of a rejection from zotero-api-client, which types its
 * errors as `any` (`ErrorResponse.response.status`). 0 when there is none,
 * such as a request that got no answer.
 */
export function errorStatus(error: unknown): number {
    if (typeof error !== "object" || error === null) return 0;
    const status = (error as { response?: { status?: unknown } }).response
        ?.status;
    return typeof status === "number" ? status : 0;
}

/**
 * A Zotero Web API failure as a ZotFlowError: 401 and 403 mean the key is
 * not accepted, 429 that Zotero asks us to slow down, no status that no
 * answer came. Only the message is kept: the client's error carries the
 * request's options, API key included, so it never becomes a `cause`.
 */
export function webApiError(
    error: unknown,
    context: string,
    message: string,
): ZotFlowError {
    const status = errorStatus(error);
    if (status === 401 || status === 403) {
        return new ZotFlowError(
            ZotFlowErrorCode.AUTH_INVALID,
            context,
            `${message}: Zotero did not accept the API key (${status})`,
            { status },
        );
    }
    if (status === 429) {
        return new ZotFlowError(
            ZotFlowErrorCode.API_LIMIT,
            context,
            `${message}: Zotero asks to wait before the next request (429)`,
            { status },
        );
    }
    const detail = errorMessage(error);
    return new ZotFlowError(
        ZotFlowErrorCode.NETWORK_ERROR,
        context,
        status === 0 ? `${message}: ${detail}` : `${message} (${status})`,
        status === 0 ? undefined : { status },
    );
}
