import type {
    BackendCapabilities,
    BackendKind,
} from "backend/contracts/backend";
import type {
    AnyZoteroItem,
    ZoteroCollection,
    ZoteroGroup,
    ZoteroKeyAccess,
} from "shared/zotero/api";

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

/**
 * One Zotero server, as the sync engine needs it: the same facts whether
 * they come from the Web API or from desktop Zotero (Design canvas,
 * Connection). Every call that reads a library answers with the library
 * version it saw. A failed request rejects with a ZotFlowError whose `data`
 * carries the HTTP `status` when the server answered; 412 means the library
 * changed since `ifUnmodifiedSinceVersion`. Waiting out rate limits is the
 * backend's own business.
 */
export interface Backend {
    readonly kind: BackendKind;
    readonly capabilities: BackendCapabilities;

    /** The account's identity, access and groups. */
    account(signal?: AbortSignal): Promise<AccountFacts>;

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
     * What was deleted after `since`, or `null` when this server keeps no
     * record of deletions: then only a complete listing shows them.
     */
    deleted(
        library: LibraryRef,
        since: number,
        signal?: AbortSignal,
    ): Promise<Deletions | null>;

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
