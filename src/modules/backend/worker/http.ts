import { errorMessage, ZotFlowError, ZotFlowErrorCode } from "common/error";

/**
 * How long a request may go without an answer. Obsidian's `requestUrl` has
 * neither a timeout nor a way to stop it, so the request itself may go on:
 * a write given up on may still be applied.
 */
export const REQUEST_TIMEOUT_MS = 120_000;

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

/** As much of an answer's body as a log entry keeps. */
const MAX_LOGGED_BODY = 1000;

/**
 * What the server answered in a rejection from zotero-api-client, for the
 * log: its headers and the start of its body. Nothing of the request, which
 * carries the API key; should the answer repeat the key, it is blanked.
 */
export function answerForLog(error: unknown): {
    headers: Record<string, string>;
    body: string;
} {
    const { response, reason, options } = error as {
        response?: { headers?: Headers };
        reason?: unknown;
        options?: { zoteroApiKey?: unknown };
    };
    const key = options?.zoteroApiKey;
    const clean = (text: string) =>
        typeof key === "string" && key !== ""
            ? text.replaceAll(key, "[API key]")
            : text;
    const headers: Record<string, string> = {};
    response?.headers?.forEach((value, name) => {
        if (name !== "set-cookie") headers[name] = clean(value);
    });
    return {
        headers,
        body:
            typeof reason === "string"
                ? clean(reason).slice(0, MAX_LOGGED_BODY)
                : "",
    };
}

/**
 * A Zotero Web API failure as a ZotFlowError: 401 and 403 mean the key is
 * not accepted (403 on a `write`: the library may not be changed), 429 that
 * Zotero asks us to slow down, no status that no answer came. Only the message is kept: the client's error carries the
 * request's options, API key included, so it never becomes a `cause`.
 */
export function webApiError(
    error: unknown,
    context: string,
    message: string,
    { write = false } = {},
): ZotFlowError {
    const status = errorStatus(error);
    if (status === 403 && write) {
        return new ZotFlowError(
            ZotFlowErrorCode.AUTH_INVALID,
            context,
            `${message}: Zotero does not allow changes to this library (403)`,
            { status },
        );
    }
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
