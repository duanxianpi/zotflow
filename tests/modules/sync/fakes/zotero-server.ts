/**
 * In-memory Zotero Web API, faked at the HTTP layer.
 *
 * `worker.ts` installs its proxied fetch onto `globalThis.fetch`, and
 * `zotero-api-client` calls that global — so replacing `globalThis.fetch` puts
 * a fake server underneath `SyncService` without touching a line of sync code.
 *
 * Faking here rather than at the service boundary keeps the parts that
 * actually break under test: `Last-Modified-Version` bookkeeping, 412
 * optimistic-locking conflicts, `format=versions` deltas, tombstones, and the
 * request chunking (`PULL_BULK_SIZE`, `UPDATE_BULK_SIZE`).
 *
 * Modelled endpoints:
 *   GET    /keys/current
 *   GET    /users/{id}/groups
 *   GET    /{users|groups}/{id}/items?format=versions&since=N
 *   GET    /{users|groups}/{id}/items?itemKey=A,B,C
 *   GET    /{users|groups}/{id}/collections?format=versions&since=N
 *   GET    /{users|groups}/{id}/collections?collectionKey=A,B,C
 *   GET    /{users|groups}/{id}/deleted?since=N
 *   POST   /{users|groups}/{id}/items
 *   DELETE /{users|groups}/{id}/items/{key}
 *
 * Anything else throws, so an unmodelled call surfaces as a loud failure
 * instead of a silent 404 the code under test may swallow.
 *
 * With `flavor: "local"` it is desktop Zotero's Local API instead, as
 * measured on Zotero 10 (docs/zotero-backends-feasibility.md, memory notes):
 * served at 127.0.0.1:23119/api; a request without `Zotero-Allowed-Request`
 * gets no answer; every answer carries `Zotero-Server-ID`; reads need no
 * key; a write needs the server ID (428 without, 412 for another) and the
 * key (401); no `/keys/current` or `/deleted` (404); `/users/0` is the
 * user; lists leave out trashed objects unless `includeTrashed=1`; an item
 * type's own text fields are left out of item data when empty.
 */
import {
    ITEM_TYPE_FIELDS,
    ITEM_TYPES_WITH_CREATORS,
} from "common/zotero/item-type-fields";

import type { ZoteroKeyAccess } from "common/zotero/api";

const API_HOST = "api.zotero.org";
const LOCAL_HOST = "127.0.0.1:23119";

export interface FakeZoteroItem {
    key: string;
    version: number;
    library: { type: string; id: number; name: string };
    data: Record<string, unknown>;
    csljson?: Record<string, unknown>;
    /** Sent on every response, as the real API does; not stored. */
    meta?: Record<string, unknown>;
}

export interface FakeZoteroCollection {
    key: string;
    version: number;
    library: { type: string; id: number; name: string };
    data: Record<string, unknown>;
}

export interface RecordedRequest {
    method: string;
    url: string;
    path: string;
    query: URLSearchParams;
    headers: Headers;
    body: unknown;
}

/** Forced failure, consumed by the next matching request (or kept: `always`). */
export interface FailureSpec {
    /** HTTP status to answer with. Ignored when `networkError` is set. */
    status?: number;
    /** Only fail requests whose path contains this substring. */
    pathIncludes?: string;
    /**
     * Only fail requests using this method. Needed to target a write: reads
     * and writes share the /items path, and reads happen first.
     */
    method?: string;
    /**
     * Reject the request instead of answering it, as a dropped connection
     * would. The API client then throws an error with no `.response`, which
     * is a different branch from any HTTP status.
     */
    networkError?: boolean;
    /**
     * Handle the request first, then answer with the failure: a gateway
     * that fails after Zotero stored the write.
     */
    applied?: boolean;
    /** Fail every matching request, until `clearFailures`. */
    always?: boolean;
    /** Only fail requests this says yes to. */
    when?: (request: RecordedRequest) => boolean;
    /** Response body. Defaults to a short text message. */
    body?: unknown;
    /** Extra response headers, e.g. `{ "Last-Modified-Version": "9" }`. */
    headers?: Record<string, string>;
}

export interface FakeLibraryHandle {
    readonly id: number;
    readonly type: "user" | "group";
    /** Current library version — bumps on every write. */
    readonly version: number;
    readonly items: Map<string, FakeZoteroItem>;
    readonly collections: Map<string, FakeZoteroCollection>;

    /** Put the library at least at `version`, as earlier writes would have. */
    advanceTo(version: number): void;
    /** Add an item as if written by another client. Bumps the library version. */
    addItem(item: {
        key: string;
        data?: Record<string, unknown>;
        csljson?: Record<string, unknown>;
    }): FakeZoteroItem;
    /** Patch an existing item's data. Bumps the library version. */
    updateItem(key: string, data: Record<string, unknown>): FakeZoteroItem;
    /** Delete an item and leave a tombstone. Bumps the library version. */
    deleteItem(key: string): void;

    addCollection(collection: {
        key: string;
        data?: Record<string, unknown>;
    }): FakeZoteroCollection;
    updateCollection(
        key: string,
        data: Record<string, unknown>,
    ): FakeZoteroCollection;
    deleteCollection(key: string): void;

    /* -- write-outcome controls ---------------------------------------
     * A Zotero write does not answer yes/no per item: the response splits
     * the payload into `successful`, `unchanged` and `failed`, and sync
     * takes a different branch for each. These let a test put a specific
     * key into a specific bucket without hand-rolling a whole response. */

    /** Report `key` under `failed` on the next write that includes it. */
    rejectWrite(key: string, failure: { code: number; message: string }): void;
    /** Report `key` under `unchanged` on the next write that includes it. */
    treatAsUnchanged(key: string): void;
    /**
     * Store a submitted `from` key under `to` instead, echoing the new key
     * back. Models the server declining a client-provided key on create.
     */
    remapKey(from: string, to: string): void;
}

export interface FakeZoteroServerOptions {
    /** The Web API (default) or desktop Zotero's Local API. */
    flavor?: "web" | "local";
    /** Local: the `Zotero-Server-ID` of the fake Zotero database. */
    serverID?: string;
    /**
     * Expected `Zotero-API-Key` header. Web: a mismatch gets a 403. Local:
     * the write key; a write without it gets a 401.
     */
    apiKey?: string;
    /** User id for `/keys/current`. Defaults to 1. */
    userID?: number;
    /** Group ids reported as joined by the key. Defaults to none. */
    joinedGroups?: number[];
    /** What the key may do. Defaults to everything. */
    access?: ZoteroKeyAccess;
    /** Username reported by `/keys/current`. */
    username?: string;
}

export interface FakeZoteroServer {
    /** Get (creating on first use) the state for a library. */
    library(id: number, type?: "user" | "group"): FakeLibraryHandle;
    /** Replace `globalThis.fetch`. Call `restore()` when done. */
    install(): void;
    /** Put the original `globalThis.fetch` back. */
    restore(): void;
    /**
     * The account as `/keys/current` and `/groups` report it; change it in
     * place. `userID` (Local): the signed-in user, 0 for none.
     */
    readonly account: {
        groups: number[];
        groupNames: Map<number, string>;
        access: ZoteroKeyAccess;
        userID: number;
    };
    /** Every request the client made, in order. */
    readonly requests: RecordedRequest[];
    /** Requests whose path contains `needle`. */
    requestsFor(needle: string): RecordedRequest[];
    /** Queue a forced failure for the next matching request. */
    failNext(spec: FailureSpec): void;
    /** Forget every forced failure. */
    clearFailures(): void;
    /** Clear recorded requests (leaves library state alone). */
    clearRequests(): void;
    /** A deep copy of every library's state, for `loadState`. */
    saveState(): unknown;
    /**
     * Put library state back to a `saveState` copy. Refills the existing
     * collections in place, so `library()` handles stay valid.
     */
    loadState(saved: unknown): void;
}

interface LibraryState {
    id: number;
    type: "user" | "group";
    version: number;
    items: Map<string, FakeZoteroItem>;
    collections: Map<string, FakeZoteroCollection>;
    /** key → library version at the time of deletion. */
    deletedItems: Map<string, number>;
    deletedCollections: Map<string, number>;
    /** Pending write outcomes, each consumed by the first write that hits it. */
    rejects: Map<string, { code: number; message: string }>;
    unchanged: Set<string>;
    keyRemaps: Map<string, string>;
}

/** Delete an item and, as the real API does, its descendants; log them all. */
function deleteWithChildren(
    lib: LibraryState,
    key: string,
    version: number,
): void {
    if (!lib.items.has(key)) return;
    for (const [k, item] of [...lib.items]) {
        if (item.data.parentItem === key) deleteWithChildren(lib, k, version);
    }
    lib.items.delete(key);
    lib.deletedItems.set(key, version);
}

/**
 * Whether desktop Zotero counts the object as in the trash: deleted itself
 * or, for an item, under a deleted parent (its trash view lists those).
 */
function inTrash(
    lib: LibraryState,
    entry: { data: Record<string, unknown> },
    isItem: boolean,
): boolean {
    const seen = new Set<unknown>();
    let current: { data: Record<string, unknown> } | undefined = entry;
    while (current !== undefined && !seen.has(current)) {
        if (current.data.deleted) return true;
        if (!isItem) return false;
        seen.add(current);
        const parent: unknown = current.data.parentItem;
        current =
            typeof parent === "string" && parent !== ""
                ? lib.items.get(parent)
                : undefined;
    }
    return false;
}

/**
 * Why the Web API refuses a write whose list or map field has another type
 * (dataserver's `Items.inc.php`), or nothing. Desktop Zotero lets some of
 * these through; the fake refuses them in both flavors.
 */
function typeError(fields: Record<string, unknown>): string | undefined {
    for (const field of ["creators", "tags", "collections"]) {
        if (field in fields && !Array.isArray(fields[field]))
            return `'${field}' property must be an array`;
    }
    const { relations } = fields;
    if (
        "relations" in fields &&
        (typeof relations !== "object" ||
            relations === null ||
            (Array.isArray(relations) && relations.length > 0))
    )
        return "'relations' property must be an object";
    return undefined;
}

/**
 * Item data as the Local API sends it, in reads and write answers (measured
 * on Zotero 10.0.10, 2026-12-06): the item type's own text fields left out
 * when empty; lists and relations always there, but for embedded note
 * images, which have no `tags` or `relations`.
 */
function localData(data: Record<string, unknown>): Record<string, unknown> {
    const itemType = String(data.itemType);
    const out: Record<string, unknown> = {};
    if (data.linkMode !== "embedded_image") {
        out.tags = [];
        out.relations = {};
    }
    if (ITEM_TYPES_WITH_CREATORS.includes(itemType)) out.creators = [];
    if (!data.parentItem) out.collections = [];
    Object.assign(out, data);
    for (const field of ITEM_TYPE_FIELDS[itemType] ?? []) {
        if (out[field] === "") delete out[field];
    }
    return out;
}

function text(body: string, status: number): Response {
    return new Response(body, {
        status,
        headers: { "Content-Type": "text/plain" },
    });
}

function json(body: unknown, version: number, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            "Content-Type": "application/json",
            "Last-Modified-Version": String(version),
        },
    });
}

export function createFakeZoteroServer(
    options: FakeZoteroServerOptions = {},
): FakeZoteroServer {
    const local = options.flavor === "local";
    const serverID = options.serverID ?? "FAKESERVER01";
    const apiKey = options.apiKey;
    const userID = options.userID ?? 1;
    const account = {
        groups: options.joinedGroups ?? [],
        groupNames: new Map<number, string>(),
        access: options.access ?? {
            user: { library: true, files: true, notes: true, write: true },
            groups: { all: { library: true, write: true } },
        },
        userID,
    };
    const groupName = (id: number) =>
        account.groupNames.get(id) ?? `Group ${id}`;

    const libraries = new Map<number, LibraryState>();
    const requests: RecordedRequest[] = [];
    const failures: FailureSpec[] = [];
    let originalFetch: typeof globalThis.fetch | null = null;

    function state(id: number, type: "user" | "group" = "user"): LibraryState {
        let lib = libraries.get(id);
        if (!lib) {
            lib = {
                id,
                type,
                version: 0,
                items: new Map(),
                collections: new Map(),
                deletedItems: new Map(),
                deletedCollections: new Map(),
                rejects: new Map(),
                unchanged: new Set(),
                keyRemaps: new Map(),
            };
            libraries.set(id, lib);
        }
        return lib;
    }

    function libraryStub(lib: LibraryState) {
        return { type: lib.type, id: lib.id, name: `Library ${lib.id}` };
    }

    /* ---------------------------------------------------------------- */
    /*  Test-facing library handle                                      */
    /* ---------------------------------------------------------------- */

    function handle(
        id: number,
        type: "user" | "group" = "user",
    ): FakeLibraryHandle {
        const lib = state(id, type);
        return {
            id: lib.id,
            type: lib.type,
            get version() {
                return lib.version;
            },
            items: lib.items,
            collections: lib.collections,

            advanceTo(version) {
                lib.version = Math.max(lib.version, version);
            },
            addItem({ key, data = {}, csljson }) {
                const version = ++lib.version;
                const item: FakeZoteroItem = {
                    key,
                    version,
                    library: libraryStub(lib),
                    data: { key, version, itemType: "journalArticle", ...data },
                    ...(csljson ? { csljson } : {}),
                };
                lib.items.set(key, item);
                lib.deletedItems.delete(key);
                return item;
            },
            updateItem(key, data) {
                const existing = lib.items.get(key);
                if (!existing) throw new Error(`fake server: no item ${key}`);
                const version = ++lib.version;
                const item: FakeZoteroItem = {
                    ...existing,
                    version,
                    data: { ...existing.data, ...data, key, version },
                };
                lib.items.set(key, item);
                return item;
            },
            deleteItem(key) {
                lib.items.delete(key);
                lib.deletedItems.set(key, ++lib.version);
            },

            addCollection({ key, data = {} }) {
                const version = ++lib.version;
                const collection: FakeZoteroCollection = {
                    key,
                    version,
                    library: libraryStub(lib),
                    data: {
                        key,
                        version,
                        name: `Collection ${key}`,
                        parentCollection: false,
                        ...data,
                    },
                };
                lib.collections.set(key, collection);
                lib.deletedCollections.delete(key);
                return collection;
            },
            updateCollection(key, data) {
                const existing = lib.collections.get(key);
                if (!existing)
                    throw new Error(`fake server: no collection ${key}`);
                const version = ++lib.version;
                const collection: FakeZoteroCollection = {
                    ...existing,
                    version,
                    data: { ...existing.data, ...data, key, version },
                };
                lib.collections.set(key, collection);
                return collection;
            },
            deleteCollection(key) {
                lib.collections.delete(key);
                lib.deletedCollections.set(key, ++lib.version);
            },

            rejectWrite(key, failure) {
                lib.rejects.set(key, failure);
            },
            treatAsUnchanged(key) {
                lib.unchanged.add(key);
            },
            remapKey(from, to) {
                lib.keyRemaps.set(from, to);
            },
        };
    }

    /* ---------------------------------------------------------------- */
    /*  Routing                                                         */
    /* ---------------------------------------------------------------- */

    function route(req: RecordedRequest): Response {
        const { method, query, headers } = req;
        let { path } = req;

        if (local) {
            if (method !== "GET") {
                const sent = headers.get("Zotero-Server-ID");
                if (sent === null) {
                    return json(
                        { message: "Zotero-Server-ID required" },
                        0,
                        428,
                    );
                }
                if (sent !== serverID) {
                    return json(
                        { message: "Zotero-Server-ID mismatch" },
                        0,
                        412,
                    );
                }
                if (!headers.get("Zotero-API-Key")) {
                    return text(
                        "API key required -- POST /api/local/authorize to obtain one",
                        401,
                    );
                }
                if (headers.get("Zotero-API-Key") !== apiKey) {
                    return text("Invalid or expired API key", 401);
                }
            }
            if (path === "/keys/current" || /\/deleted$/.test(path)) {
                return text("Not found", 404);
            }
            path = path.replace(/^\/users\/0(?=\/|$)/, `/users/${userID}`);
        } else if (
            apiKey !== undefined &&
            headers.get("Zotero-API-Key") !== apiKey
        ) {
            return json({ message: "Invalid key" }, 0, 403);
        }

        if (path === "/keys/current") {
            return json(
                {
                    key: headers.get("Zotero-API-Key") ?? "",
                    userID,
                    username: options.username ?? "test-user",
                    displayName: "Test User",
                    access: account.access,
                },
                0,
            );
        }

        const libMatch = /^\/(users|groups)\/(\d+)(\/.*)?$/.exec(path);
        if (!libMatch) {
            throw new Error(
                `fake zotero server: unmodelled path ${method} ${path}`,
            );
        }

        const type = libMatch[1] === "users" ? "user" : "group";
        const libraryID = Number(libMatch[2]);
        const rest = libMatch[3] ?? "";
        const lib = state(libraryID, type);

        if (rest === "/groups" && local) {
            const response = json(
                account.groups.map((id) => ({
                    id,
                    version: 1,
                    links: {},
                    meta: {},
                    data: {
                        id,
                        version: 1,
                        name: groupName(id),
                        description: "",
                    },
                })),
                lib.version,
            );
            response.headers.set(
                "Link",
                `<http://${LOCAL_HOST}/api/users/0/groups>; rel="last"` +
                    (account.userID === 0
                        ? ""
                        : `, <https://www.zotero.org/users/${account.userID}/groups>; rel="alternate"`),
            );
            return response;
        }

        if (rest === "/groups") {
            // 25 a page by default, 100 at most (dataserver).
            const limit = Math.min(Number(query.get("limit") ?? 25), 100);
            const start = Number(query.get("start") ?? 0);
            return json(
                account.groups.slice(start, start + limit).map((id) => ({
                    id,
                    version: 1,
                    data: { id, name: groupName(id), type: "Private" },
                })),
                lib.version,
            );
        }

        if (rest === "/deleted") {
            const since = Number(query.get("since") ?? 0);
            return json(
                {
                    collections: [...lib.deletedCollections]
                        .filter(([, v]) => v > since)
                        .map(([k]) => k),
                    items: [...lib.deletedItems]
                        .filter(([, v]) => v > since)
                        .map(([k]) => k),
                    searches: [],
                    tags: [],
                    settings: [],
                },
                lib.version,
            );
        }

        if (rest === "/items" || rest === "/collections") {
            const isItems = rest === "/items";
            const store = isItems ? lib.items : lib.collections;

            if (method === "GET") {
                const keyParam = query.get(
                    isItems ? "itemKey" : "collectionKey",
                );
                // Local: trashed objects only on request, and never when
                // asked for by key (measured on Zotero 10.0.10: `itemKey`
                // ignores `includeTrashed`; an item under a trashed parent
                // counts as trashed).
                const listed = (entry: { data: Record<string, unknown> }) =>
                    !local ||
                    !inTrash(lib, entry, isItems) ||
                    (query.get("includeTrashed") === "1" && !keyParam);
                if (query.get("format") === "versions") {
                    const since = Number(query.get("since") ?? 0);
                    const map: Record<string, number> = {};
                    for (const [key, entry] of store) {
                        if (entry.version > since && listed(entry)) {
                            map[key] = entry.version;
                        }
                    }
                    return json(map, lib.version);
                }

                const wanted = keyParam
                    ? keyParam.split(",").filter(Boolean)
                    : [...store.keys()];
                const include = (query.get("include") ?? "data").split(",");
                const payload = wanted
                    .map((key) => store.get(key))
                    .filter((entry): entry is FakeZoteroItem => Boolean(entry))
                    .filter(listed)
                    .map((entry) => {
                        // The real API always sends `meta`; the reader reads
                        // `meta.createdByUser` off every annotation.
                        const out: Record<string, unknown> = {
                            key: entry.key,
                            version: entry.version,
                            library: entry.library,
                            meta: {},
                        };
                        if (include.includes("data")) {
                            out.data =
                                local && isItems
                                    ? localData(entry.data)
                                    : entry.data;
                        }
                        if (include.includes("csljson") && "csljson" in entry) {
                            out.csljson = entry.csljson;
                        }
                        return out;
                    });
                return json(payload, lib.version);
            }

            if (method === "DELETE" && isItems) {
                // Batch delete, measured on api.zotero.org: library-level
                // precondition (412 as a whole when stale), keys the server
                // lacks are ignored, children go with their parent and are
                // logged, and the library moves by one version per request.
                const unmodifiedSince = headers.get(
                    "If-Unmodified-Since-Version",
                );
                if (unmodifiedSince === null) {
                    return json(
                        { message: "If-Unmodified-Since-Version not provided" },
                        lib.version,
                        428,
                    );
                }
                if (Number(unmodifiedSince) < lib.version) {
                    return json(
                        { message: "Precondition failed" },
                        lib.version,
                        412,
                    );
                }
                const keys = (query.get("itemKey") ?? "")
                    .split(",")
                    .filter(Boolean);
                const newVersion = ++lib.version;
                for (const k of keys) deleteWithChildren(lib, k, newVersion);
                return new Response(null, {
                    status: 204,
                    headers: { "Last-Modified-Version": String(lib.version) },
                });
            }

            if (method === "POST" && isItems) {
                const unmodified = headers.get("If-Unmodified-Since-Version");
                if (unmodified !== null && Number(unmodified) < lib.version) {
                    return json(
                        { message: "Precondition failed" },
                        lib.version,
                        412,
                    );
                }

                const payload = (req.body ?? []) as Record<string, any>[];
                const successful: Record<string, FakeZoteroItem> = {};
                const success: Record<string, string> = {};
                const unchanged: Record<string, string> = {};
                const failed: Record<
                    string,
                    { code: number; message: string }
                > = {};

                payload.forEach((raw, index) => {
                    // Objects come as the envelope ZotFlow sends
                    // (`{ key, version, data }`) or as flat item fields.
                    const fields: Record<string, any> = raw.data ?? raw;
                    const submitted = String(raw.key ?? fields.key ?? "");
                    const sentVersion: number | undefined =
                        raw.version ?? fields.version;
                    const slot = String(index);

                    const reject = lib.rejects.get(submitted);
                    if (reject) {
                        lib.rejects.delete(submitted);
                        failed[slot] = reject;
                        return;
                    }

                    // Every object sent consumes a library version, unchanged
                    // ones included — as the real API does (verified live).
                    if (lib.unchanged.has(submitted)) {
                        lib.unchanged.delete(submitted);
                        ++lib.version;
                        unchanged[slot] = submitted;
                        return;
                    }

                    // Measured on api.zotero.org (tests/live/sync/server.live.mjs):
                    // - a key-based write needs a version or the library
                    //   precondition (428);
                    // - version 0 means "create": 412 if the key exists;
                    // - a positive version older than the item's is a 412,
                    //   one for a missing item a 404 (a newer one is accepted);
                    // - no version (precondition only) creates, or merges into
                    //   an existing item as an update.
                    const existing = lib.items.get(submitted);
                    if (sentVersion === undefined && unmodified === null) {
                        failed[slot] = {
                            code: 428,
                            message:
                                "Either If-Unmodified-Since-Version or 'version' property must be provided for 'key'-based writes",
                        };
                        return;
                    }
                    if (sentVersion === 0 && existing) {
                        failed[slot] = {
                            code: 412,
                            message: `Item has been modified since specified version (expected 0, found ${existing.version})`,
                        };
                        return;
                    }
                    if (sentVersion !== undefined && sentVersion > 0) {
                        if (!existing) {
                            failed[slot] = {
                                code: 404,
                                message: "Item doesn't exist",
                            };
                            return;
                        }
                        if (sentVersion < existing.version) {
                            failed[slot] = {
                                code: 412,
                                message: `Item has been modified since specified version (expected ${sentVersion}, found ${existing.version})`,
                            };
                            return;
                        }
                    }

                    const mistyped = typeError(fields);
                    if (mistyped) {
                        failed[slot] = { code: 400, message: mistyped };
                        return;
                    }

                    // A child needs its parent on the server, including one
                    // created earlier in this same request.
                    const parent = String(
                        fields.parentItem ?? existing?.data.parentItem ?? "",
                    );
                    if (parent && !lib.items.has(parent)) {
                        failed[slot] = {
                            code: 400,
                            message: `Parent item ${parent} not found`,
                        };
                        return;
                    }

                    // So does an item its collections. The Web says it with
                    // a 409 (dataserver's Errors.inc.php), desktop Zotero
                    // with a 400 (item.js); both read in the source.
                    const missing = (
                        (fields.collections ?? []) as string[]
                    ).find((c) => !lib.collections.has(c));
                    if (missing !== undefined) {
                        failed[slot] = local
                            ? {
                                  code: 400,
                                  message: `Collection ${missing} not found for item ${lib.id}/${submitted}`,
                              }
                            : {
                                  code: 409,
                                  message: `Collection ${missing} not found`,
                              };
                        return;
                    }

                    // The server owns the key: it may store the item under a
                    // different one than the client proposed.
                    const key = lib.keyRemaps.get(submitted) ?? submitted;
                    lib.keyRemaps.delete(submitted);

                    const newVersion = ++lib.version;
                    // An update merges the fields sent (the real API applies a
                    // partial object as a patch); a create starts fresh.
                    const {
                        key: _k,
                        version: _v,
                        library: _l,
                        links: _ln,
                        meta: _m,
                        ...sent
                    } = fields;
                    const stored: FakeZoteroItem = {
                        key,
                        version: newVersion,
                        library: libraryStub(lib),
                        data: {
                            ...(existing && key === submitted
                                ? existing.data
                                : {}),
                            ...sent,
                            key,
                            version: newVersion,
                        },
                    };
                    lib.items.set(key, stored);
                    lib.deletedItems.delete(key);
                    successful[slot] = {
                        ...stored,
                        data: local ? localData(stored.data) : stored.data,
                        meta: {},
                    };
                    success[slot] = key;
                });

                return json(
                    { successful, success, unchanged, failed },
                    lib.version,
                );
            }
        }

        const itemKeyMatch = /^\/items\/([A-Za-z0-9]+)$/.exec(rest);
        if (itemKeyMatch && method === "DELETE") {
            const key = itemKeyMatch[1]!;
            const existing = lib.items.get(key);
            if (!existing) {
                return json({ message: "Not found" }, lib.version, 404);
            }
            const unmodified = headers.get("If-Unmodified-Since-Version");
            if (unmodified !== null && Number(unmodified) < existing.version) {
                return json(
                    { message: "Precondition failed" },
                    lib.version,
                    412,
                );
            }
            deleteWithChildren(lib, key, ++lib.version);
            return new Response(null, {
                status: 204,
                headers: { "Last-Modified-Version": String(lib.version) },
            });
        }

        if (itemKeyMatch && method === "GET") {
            const entry = lib.items.get(itemKeyMatch[1]!);
            if (!entry) return json({ message: "Not found" }, lib.version, 404);
            if (!local) return json(entry, lib.version);
            // Local: trashed items too; the header is the item's version.
            const include = (query.get("include") ?? "data").split(",");
            return json(
                {
                    key: entry.key,
                    version: entry.version,
                    library: entry.library,
                    meta: {},
                    data: localData(entry.data),
                    ...(include.includes("csljson") && "csljson" in entry
                        ? { csljson: entry.csljson }
                        : {}),
                },
                entry.version,
            );
        }

        const collectionKeyMatch = /^\/collections\/([A-Za-z0-9]+)$/.exec(rest);
        if (local && collectionKeyMatch && method === "GET") {
            const entry = lib.collections.get(collectionKeyMatch[1]!);
            if (!entry) return json({ message: "Not found" }, lib.version, 404);
            return json(entry, entry.version);
        }

        throw new Error(
            `fake zotero server: unmodelled route ${method} ${path}${
                query.size ? `?${query}` : ""
            }`,
        );
    }

    /* ---------------------------------------------------------------- */
    /*  fetch shim                                                      */
    /* ---------------------------------------------------------------- */

    const fakeFetch = async (
        input: RequestInfo | URL,
        init?: RequestInit,
    ): Promise<Response> => {
        const rawUrl =
            typeof input === "string"
                ? input
                : input instanceof URL
                  ? input.href
                  : input.url;
        const url = new URL(rawUrl);
        const host = local ? LOCAL_HOST : API_HOST;

        if (url.host !== host) {
            throw new Error(
                `fake zotero server: unexpected host ${url.host} (only ${host} is served)`,
            );
        }
        let pathname = url.pathname;
        if (local) {
            if (!pathname.startsWith("/api/")) {
                throw new Error(
                    `fake zotero server: Local API paths start with /api (${pathname})`,
                );
            }
            pathname = pathname.slice("/api".length);
            // Zotero drops a request from a browser user agent without it.
            if (
                new Headers(init?.headers).get("Zotero-Allowed-Request") !== "1"
            ) {
                throw new TypeError("net::ERR_EMPTY_RESPONSE");
            }
        }

        let body: unknown = undefined;
        if (typeof init?.body === "string") {
            try {
                body = JSON.parse(init.body);
            } catch {
                body = init.body;
            }
        }

        const record: RecordedRequest = {
            method: (init?.method ?? "GET").toUpperCase(),
            url: rawUrl,
            path: pathname,
            query: url.searchParams,
            headers: new Headers(init?.headers),
            body,
        };
        requests.push(record);

        const failureIndex = failures.findIndex(
            (f) =>
                (!f.pathIncludes || record.path.includes(f.pathIncludes)) &&
                (!f.method || f.method.toUpperCase() === record.method) &&
                (!f.when || f.when(record)),
        );
        if (failureIndex !== -1) {
            const failure = failures[failureIndex]!;
            if (!failure.always) failures.splice(failureIndex, 1);
            if (failure.applied) route(record);
            if (failure.networkError) {
                throw new TypeError(`fetch failed: ${record.path}`);
            }
            const status = failure.status ?? 500;
            return new Response(
                typeof failure.body === "string" || failure.body === undefined
                    ? ((failure.body as string) ?? `Forced ${status}`)
                    : JSON.stringify(failure.body),
                { status, headers: failure.headers },
            );
        }

        const response = route(record);
        if (local) response.headers.set("Zotero-Server-ID", serverID);
        return response;
    };

    return {
        library: handle,
        account,
        saveState() {
            return structuredClone([...libraries.values()]);
        },
        loadState(saved) {
            for (const copy of saved as LibraryState[]) {
                const lib = state(copy.id, copy.type);
                lib.version = copy.version;
                const refill = <K, V>(into: Map<K, V>, from: Map<K, V>) => {
                    into.clear();
                    for (const [k, v] of from) into.set(k, structuredClone(v));
                };
                refill(lib.items, copy.items);
                refill(lib.collections, copy.collections);
                refill(lib.deletedItems, copy.deletedItems);
                refill(lib.deletedCollections, copy.deletedCollections);
                refill(lib.rejects, copy.rejects);
                refill(lib.keyRemaps, copy.keyRemaps);
                lib.unchanged.clear();
                for (const k of copy.unchanged) lib.unchanged.add(k);
            }
        },
        install() {
            if (originalFetch)
                throw new Error("fake zotero server already installed");
            originalFetch = globalThis.fetch;
            globalThis.fetch = fakeFetch;
        },
        restore() {
            if (originalFetch) globalThis.fetch = originalFetch;
            originalFetch = null;
        },
        requests,
        requestsFor: (needle) =>
            requests.filter((r) => r.path.includes(needle)),
        failNext: (spec) => {
            failures.push(spec);
        },
        clearFailures: () => {
            failures.length = 0;
        },
        clearRequests: () => {
            requests.length = 0;
        },
    };
}
