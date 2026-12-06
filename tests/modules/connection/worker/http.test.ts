import { describe, expect, test } from "vitest";

import { errorStatus, webApiError } from "modules/connection/worker/http";
import { ZotFlowErrorCode } from "common/error";

/** What zotero-api-client rejects with: the request's options included. */
function clientError(status: number) {
    return Object.assign(new Error(`Unexpected status code: ${status}`), {
        response: { status },
        options: { apiKey: "SECRET-KEY" },
    });
}

describe("errorStatus", () => {
    test("reads the response's status", () => {
        expect(errorStatus(clientError(412))).toBe(412);
    });

    test.each([
        ["no response", new TypeError("offline")],
        ["a non-numeric status", { response: { status: "x" } }],
        ["not an object", "boom"],
        ["null", null],
    ])("is 0 for %s", (_name, error) => {
        expect(errorStatus(error)).toBe(0);
    });
});

describe("webApiError", () => {
    test.each([
        [401, ZotFlowErrorCode.AUTH_INVALID],
        [403, ZotFlowErrorCode.AUTH_INVALID],
        [429, ZotFlowErrorCode.API_LIMIT],
        [500, ZotFlowErrorCode.NETWORK_ERROR],
    ])("maps %i to %s, with the status", (status, code) => {
        const error = webApiError(clientError(status), "Ctx", "Doing it");
        expect(error.code).toBe(code);
        expect(error.context).toBe("Ctx");
        expect(error.data).toEqual({ status });
    });

    test("no answer is a network error with the reason", () => {
        const error = webApiError(new TypeError("offline"), "Ctx", "Doing it");
        expect(error.code).toBe(ZotFlowErrorCode.NETWORK_ERROR);
        expect(error.message).toBe("Doing it: offline");
        expect(error.data).toBeUndefined();
    });

    test("never carries the client's error, which holds the key", () => {
        for (const status of [0, 403, 429, 500]) {
            const error = webApiError(
                status === 0 ? new TypeError("x") : clientError(status),
                "Ctx",
                "Doing it",
            );
            expect(
                JSON.stringify({ ...error, m: error.message }),
            ).not.toContain("SECRET-KEY");
        }
    });
});
