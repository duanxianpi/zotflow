import {
    answerForLog,
    errorStatus,
    REQUEST_TIMEOUT_MS,
    webApiError,
} from "modules/backend/worker/http";
import { missingVersion } from "modules/backend/worker/backend";
import { ZotFlowError, ZotFlowErrorCode } from "common/error";
import { waitAtMost } from "common/timers";

import type { ApiChain, RequestOptions } from "zotero-api-client";
import type { BackendCapabilities } from "modules/backend/worker/capabilities";
import type {
    AccountFacts,
    AccountOptions,
    Backend,
    Deletions,
    Fetched,
    LibraryRef,
    VersionListing,
    WriteResponse,
} from "modules/backend/worker/backend";
import type {
    AnyZoteroItem,
    ZoteroCollection,
    ZoteroGroup,
    ZoteroKey,
} from "common/zotero/api";

const CONTEXT = "WebBackend";

/** Waits after a 429 or 503 without a server delay, in seconds (Zotero's `rateDelayIntervals`). */
const RATE_DELAYS_S = [30, 60, 300];

/** The longest wait a sync sits through, in seconds; a longer one ends it. */
const MAX_WAIT_S = 300;

/** Groups per request (API limit). */
const GROUPS_PAGE = 100;

export type BackendLog = (
    level: "debug" | "info" | "warn" | "error",
    message: string,
    details?: Record<string, unknown>,
) => void;

export interface WebBackendOptions {
    /** The client for the current key; asked again for every request. */
    client: () => ApiChain;
    log: BackendLog;
    /** Waits `ms`, rejecting if `signal` aborts. */
    sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
    now?: () => number;
}

/** A response's body as the client exposes it. */
interface ClientResponse {
    raw: unknown;
    response?: { headers?: Headers };
    getData(): unknown;
    getVersion(): number | null;
}

/** The library version an answer states; without one it is not trusted. */
function statedVersion(response: ClientResponse, action: string): number {
    const version = response.getVersion();
    if (version === null || !Number.isFinite(version))
        throw missingVersion(CONTEXT, action);
    return version;
}

/** The seconds the first of `names` that an answer carries asks for; NaN for none. */
function askedDelay(answer: unknown, ...names: string[]): number {
    const headers = (answer as { response?: { headers?: Headers } }).response
        ?.headers;
    for (const name of names) {
        const value = headers?.get?.(name);
        if (value !== null && value !== undefined && value !== "")
            return Number(value);
    }
    return NaN;
}

/**
 * The Zotero Web API (api.zotero.org) as a backend, over zotero-api-client
 * and so over the worker's global fetch, which the app routes through the
 * main thread.
 */
export class WebBackend implements Backend {
    readonly kind = "web";
    readonly capabilities: BackendCapabilities = {
        write: true,
        files: true,
        groups: true,
        groupAccess: true,
    };

    /** No request before this time (ms): Zotero asked to wait. */
    private notBefore = 0;

    constructor(private readonly options: WebBackendOptions) {}

    async account(
        signal?: AbortSignal,
        { wait = true }: AccountOptions = {},
    ): Promise<AccountFacts> {
        const options = { maxWaitS: wait ? MAX_WAIT_S : 0 };
        const key = (
            await this.request(
                (c) => c.verifyKeyAccess().get(),
                "Verifying the API key",
                signal,
                options,
            )
        ).getData() as ZoteroKey;
        const groups = await this.groups(key.userID, signal, options);
        return {
            userID: key.userID,
            username: key.username,
            displayName: key.displayName,
            access: key.access ?? {},
            groups,
        };
    }

    /** Every group of the user: the server answers 25 unless asked for more. */
    private async groups(
        userID: number,
        signal: AbortSignal | undefined,
        options: { maxWaitS: number },
    ): Promise<ZoteroGroup[]> {
        const found = new Map<number, ZoteroGroup>();
        for (let start = 0; ; start += GROUPS_PAGE) {
            const page = (
                await this.request(
                    (c) =>
                        c
                            .library("user", userID)
                            .groups()
                            .get({ limit: GROUPS_PAGE, start }),
                    "Fetching the groups",
                    signal,
                    options,
                )
            ).getData() as ZoteroGroup[];
            for (const group of page) found.set(group.id, group);
            if (page.length < GROUPS_PAGE) return [...found.values()];
        }
    }

    itemVersions(
        library: LibraryRef,
        since: number,
        signal?: AbortSignal,
    ): Promise<VersionListing> {
        return this.listing(
            (c) => c.library(library.type, library.id).items(),
            since,
            "Listing item versions",
            signal,
        );
    }

    collectionVersions(
        library: LibraryRef,
        since: number,
        signal?: AbortSignal,
    ): Promise<VersionListing> {
        return this.listing(
            (c) => c.library(library.type, library.id).collections(),
            since,
            "Listing collection versions",
            signal,
        );
    }

    async items(
        library: LibraryRef,
        keys: string[],
        options: { csljson: boolean },
        signal?: AbortSignal,
    ): Promise<Fetched<AnyZoteroItem>> {
        const query: Partial<RequestOptions> = {
            itemKey: keys.join(","),
            includeTrashed: true,
        };
        // Server-side CSL-JSON, stored for the citation template filters.
        if (options.csljson) query.include = "data,csljson";
        const response = await this.request(
            (c) => c.library(library.type, library.id).items().get(query),
            "Fetching items",
            signal,
        );
        return {
            version: statedVersion(response, "Fetching items"),
            objects: response.raw as AnyZoteroItem[],
        };
    }

    async collections(
        library: LibraryRef,
        keys: string[],
        signal?: AbortSignal,
    ): Promise<Fetched<ZoteroCollection>> {
        const response = await this.request(
            (c) =>
                c
                    .library(library.type, library.id)
                    .collections()
                    .get({
                        collectionKey: keys.join(","),
                        includeTrashed: true,
                    }),
            "Fetching collections",
            signal,
        );
        return {
            version: statedVersion(response, "Fetching collections"),
            objects: response.raw as ZoteroCollection[],
        };
    }

    async deleted(
        library: LibraryRef,
        since: number,
        signal?: AbortSignal,
    ): Promise<Deletions> {
        const response = await this.request(
            (c) => c.library(library.type, library.id).deleted(since).get(),
            "Listing deletions",
            signal,
        );
        const data = response.getData() as {
            items?: string[];
            collections?: string[];
        };
        return {
            version: statedVersion(response, "Listing deletions"),
            items: data.items ?? [],
            collections: data.collections ?? [],
        };
    }

    async writeItems(
        library: LibraryRef,
        objects: unknown[],
        ifUnmodifiedSinceVersion: number,
        signal?: AbortSignal,
    ): Promise<{ version: number; response: WriteResponse }> {
        const response = await this.request(
            (c) =>
                c
                    .library(library.type, library.id)
                    .items()
                    .post(objects, { ifUnmodifiedSinceVersion }),
            "Uploading items",
            signal,
            { write: true },
        );
        return {
            version: statedVersion(response, "Uploading items"),
            response: response.raw as WriteResponse,
        };
    }

    async deleteItems(
        library: LibraryRef,
        keys: string[],
        ifUnmodifiedSinceVersion: number,
        signal?: AbortSignal,
    ): Promise<{ version: number }> {
        const response = await this.request(
            (c) =>
                c
                    .library(library.type, library.id)
                    .items()
                    .delete(keys, { ifUnmodifiedSinceVersion }),
            "Deleting items",
            signal,
            { write: true },
        );
        return { version: statedVersion(response, "Deleting items") };
    }

    private async listing(
        target: (client: ApiChain) => ApiChain,
        since: number,
        action: string,
        signal?: AbortSignal,
    ): Promise<VersionListing> {
        const query: Partial<RequestOptions> = {
            format: "versions",
            includeTrashed: true,
        };
        if (since > 0) query.since = since;
        const response = await this.request(
            (c) => target(c).get(query),
            action,
            signal,
        );
        const version = statedVersion(response, action);
        const versions = (await (response.raw as Response).json()) as Record<
            string,
            number
        >;
        return { version, versions };
    }

    private now(): number {
        return this.options.now?.() ?? Date.now();
    }

    /** Keeps requests away for `seconds`, or longer if already asked to. */
    private holdOff(seconds: number): void {
        if (seconds > 0)
            this.notBefore = Math.max(
                this.notBefore,
                this.now() + seconds * 1000,
            );
    }

    /**
     * Waits until Zotero takes requests again. A wait longer than
     * `maxWaitS` fails instead, saying when to try again; `answered` is what is
     * known of this request so far (one not sent counts as a 429).
     */
    private async waitTurn(
        action: string,
        signal: AbortSignal | undefined,
        maxWaitS: number,
        answered: { status: number; resent?: true } = { status: 429 },
    ): Promise<void> {
        const wait = this.notBefore - this.now();
        if (wait <= 0) return;
        if (wait > maxWaitS * 1000) {
            const until = new Date(this.notBefore).toLocaleString("en-US", {
                dateStyle: "medium",
                timeStyle: "short",
            });
            throw new ZotFlowError(
                ZotFlowErrorCode.API_LIMIT,
                CONTEXT,
                `${action}: Zotero asks to wait. Try again after ${until}`,
                { ...answered, retryAt: this.notBefore },
            );
        }
        const until = this.notBefore;
        await this.options.sleep(wait, signal);
        if (this.notBefore === until) this.notBefore = 0;
    }

    /**
     * Runs a request, when Zotero takes one: a `Backoff` on any answer holds
     * back the next. Waits out 429s and 503s with the server's delay or
     * Zotero's own, then fails as a ZotFlowError that keeps the status
     * (and never the client's error, which carries the API key). A failure
     * after a 503 says the request was sent again (`resent`): the first one
     * may have been applied behind it. No answer in time fails too, and an
     * abort stops the wait: either way the request may still be applied.
     */
    private async request(
        send: (client: ApiChain) => Promise<unknown>,
        action: string,
        signal?: AbortSignal,
        { write = false, maxWaitS = MAX_WAIT_S } = {},
    ): Promise<ClientResponse> {
        let resent: true | undefined;
        const failure = (error: unknown) => {
            const out = webApiError(error, CONTEXT, action, { write });
            if (resent) out.data = { ...out.data, resent };
            return out;
        };
        await this.waitTurn(action, signal, maxWaitS);
        for (let attempt = 0; ; attempt++) {
            if (signal?.aborted) throw new Error("Aborted");
            try {
                const answer = (await waitAtMost(send(this.options.client()), {
                    ms: REQUEST_TIMEOUT_MS,
                    signal,
                })) as ClientResponse;
                const backoff = askedDelay(answer, "Backoff");
                if (backoff > 0) {
                    this.options.log(
                        "info",
                        `Zotero asked to slow down; the next request waits ${backoff}s`,
                        { action },
                    );
                    this.holdOff(backoff);
                }
                return answer;
            } catch (error) {
                if (signal?.aborted) throw new Error("Aborted");
                const status = errorStatus(error);
                const limited = status === 429 || status === 503;
                if (!limited) {
                    this.holdOff(askedDelay(error, "Backoff"));
                    throw failure(error);
                }
                // Why Zotero limits requests is only in its answer.
                const details = { action, ...answerForLog(error) };
                if (attempt >= RATE_DELAYS_S.length) {
                    this.options.log(
                        "warn",
                        `Zotero still asks to slow down (${status}); giving up`,
                        details,
                    );
                    throw failure(error);
                }
                const delay = askedDelay(error, "Retry-After", "Backoff");
                const given = Number.isFinite(delay);
                const wait = given ? delay : RATE_DELAYS_S[attempt]!;
                this.options.log(
                    "warn",
                    wait > maxWaitS
                        ? `Zotero asked to slow down (${status}) for ${wait}s; giving up`
                        : `Zotero asked to slow down (${status}); waiting ${wait}s` +
                              (given ? "" : " (it gave no delay)"),
                    details,
                );
                this.holdOff(wait);
                await this.waitTurn(action, signal, maxWaitS, {
                    status,
                    ...(resent ? { resent } : {}),
                });
                if (status === 503) resent = true;
            }
        }
    }
}
