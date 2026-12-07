import { ZotFlowError, ZotFlowErrorCode } from "common/error";

import type {
    BackendCapabilities,
    BackendKind,
} from "modules/backend/worker/capabilities";
import type {
    AnyZoteroItem,
    ZoteroCollection,
    ZoteroGroup,
    ZoteroKeyAccess,
} from "common/zotero/api";

/** One library on the server. */
export interface LibraryRef {
    type: "user" | "group";
    id: number;
}

/** Keys and their versions, as of the library version `version`. */
export interface VersionListing {
    version: number;
    versions: Record<string, number>;
}

/** Objects fetched by key, answered at library version `version`. */
export interface Fetched<T> {
    version: number;
    objects: T[];
}

/** Keys deleted on the server since a version, as of `version`. */
export interface Deletions {
    version: number;
    items: string[];
    collections: string[];
}

/** Zotero's multi-write answer, keyed by the object's index in the request. */
export interface WriteResponse {
    successful?: Record<string, AnyZoteroItem>;
    unchanged?: Record<string, unknown>;
    failed?: Record<string, { code?: number; message?: string }>;
}

/** Who the account is and which libraries it may use. */
export interface AccountFacts {
    userID: number;
    username: string;
    displayName: string;
    access: ZoteroKeyAccess;
    groups: ZoteroGroup[];
}

export interface AccountOptions {
    /**
     * False when someone is waiting for the answer: where Zotero asks to
     * slow down, fail at once with API_LIMIT, whose `data.retryAt` (ms) says
     * when it takes requests again.
     */
    wait?: boolean;
}

/**
 * One Zotero server, as the sync engine needs it: the same facts whether
 * they come from the Web API or from desktop Zotero (Design canvas,
 * Connection). Every call that reads a library answers with the library
 * version it saw (a write, the version it left); an answer that does not
 * state it is not trusted and rejects. A failed request rejects with a
 * ZotFlowError whose `data` carries the HTTP `status` when the server
 * answered; 412 means the library changed since `ifUnmodifiedSinceVersion`.
 * Whether a failed write may have been applied is `writeRefused`'s answer.
 * Waiting out rate limits is the backend's own business, unless the caller
 * asks it not to (`AccountOptions`).
 */
export interface Backend {
    readonly kind: BackendKind;
    readonly capabilities: BackendCapabilities;

    /** The account's identity, access and groups. */
    account(
        signal?: AbortSignal,
        options?: AccountOptions,
    ): Promise<AccountFacts>;

    /** Every item (trashed included) changed after `since`; 0 lists all. */
    itemVersions(
        library: LibraryRef,
        since: number,
        signal?: AbortSignal,
    ): Promise<VersionListing>;

    /** Every collection (trashed included) changed after `since`; 0 lists all. */
    collectionVersions(
        library: LibraryRef,
        since: number,
        signal?: AbortSignal,
    ): Promise<VersionListing>;

    /**
     * Items by key, trashed included; with `csljson`, their CSL-JSON too.
     * At most 100 keys. A server may answer with other items besides.
     */
    items(
        library: LibraryRef,
        keys: string[],
        options: { csljson: boolean },
        signal?: AbortSignal,
    ): Promise<Fetched<AnyZoteroItem>>;

    /** Collections by key, trashed included. At most 100 keys. */
    collections(
        library: LibraryRef,
        keys: string[],
        signal?: AbortSignal,
    ): Promise<Fetched<ZoteroCollection>>;

    /**
     * What was deleted after `since`. Absent on a server that keeps no
     * record of deletions: there only a complete listing shows them.
     */
    deleted?(
        library: LibraryRef,
        since: number,
        signal?: AbortSignal,
    ): Promise<Deletions>;

    /** Creates or updates items, if the library is still at `ifUnmodifiedSinceVersion`. At most 50. */
    writeItems(
        library: LibraryRef,
        objects: unknown[],
        ifUnmodifiedSinceVersion: number,
        signal?: AbortSignal,
    ): Promise<{ version: number; response: WriteResponse }>;

    /** Deletes items, if the library is still at `ifUnmodifiedSinceVersion`. At most 50. */
    deleteItems(
        library: LibraryRef,
        keys: string[],
        ifUnmodifiedSinceVersion: number,
        signal?: AbortSignal,
    ): Promise<{ version: number }>;
}

/** The HTTP status a backend's failure carries; 0 when no answer came. */
export function backendStatus(error: unknown): number {
    if (!(error instanceof ZotFlowError)) return 0;
    const status = (error.data as { status?: unknown } | undefined)?.status;
    return typeof status === "number" ? status : 0;
}

/**
 * Whether a failed write certainly changed nothing: the server refused the
 * request (4xx). Anything else leaves it open: no answer, a 5xx (a gateway
 * may fail after Zotero stored the write), an answer that could not be
 * read, or a refusal of a request sent again (`resent`), which may be
 * refused for what its first sending did.
 */
export function writeRefused(error: unknown): boolean {
    const status = backendStatus(error);
    if (status < 400 || status >= 500) return false;
    return (error as ZotFlowError).data?.resent !== true;
}

/** A successful answer that does not state the library version. */
export function missingVersion(context: string, action: string): ZotFlowError {
    return new ZotFlowError(
        ZotFlowErrorCode.PARSE_ERROR,
        context,
        `${action}: the answer does not state the library version, so it may not come from Zotero`,
    );
}
