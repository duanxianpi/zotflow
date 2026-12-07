import { missingVersion } from "modules/backend/worker/backend";
import { REQUEST_TIMEOUT_MS } from "modules/backend/worker/http";
import { fillOmittedFields } from "modules/backend/worker/local-items";
import { ZotFlowError, ZotFlowErrorCode } from "common/error";
import { waitAtMost } from "common/timers";

import type { BackendCapabilities } from "modules/backend/worker/capabilities";
import type {
    LocalAuthorization,
    LocalZoteroFacts,
} from "modules/backend/protocol/local";
import type {
    AccountFacts,
    Backend,
    Fetched,
    LibraryRef,
    VersionListing,
    WriteResponse,
} from "modules/backend/worker/backend";
import type { BackendLog } from "modules/backend/worker/web";
import type {
    AnyZoteroItem,
    ZoteroCollection,
    ZoteroGroup,
} from "common/zotero/api";

const CONTEXT = "LocalBackend";

const LOCAL_API_OFF =
    "Zotero's Local API is off. Turn on \"Allow other applications on this computer to communicate with Zotero\" in Zotero's settings (Advanced).";

/** Desktop Zotero's Local API. */
export const LOCAL_API_ROOT = "http://127.0.0.1:23119/api";

/** `fetch` as the worker hands it out (through the main thread). */
export type LocalFetch = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * Headers every Local API request carries. Zotero drops requests from a
 * browser user agent (Obsidian's requestUrl sends one) unless they carry
 * `Zotero-Allowed-Request` (docs/zotero-backends-feasibility.md §12.1).
 */
export const LOCAL_HEADERS: Readonly<Record<string, string>> = {
    "Zotero-API-Version": "3",
    "Zotero-Allowed-Request": "1",
};

export interface LocalBackendOptions {
    fetch: LocalFetch;
    /** The Zotero database the connection belongs to (`Zotero-Server-ID`). */
    serverID: string;
    /** The write key Zotero granted; `""` for none. Read for every write. */
    apiKey: () => string;
    log: BackendLog;
    /** Zotero refused the key (401): uploads stop until another key comes. */
    onWriteRefused?: () => void;
}

interface Request {
    method: "GET" | "POST" | "DELETE";
    path: string;
    query?: Record<string, string | number | undefined>;
    body?: unknown;
    ifUnmodifiedSinceVersion?: number;
}

/** An item Zotero answered with, its omitted fields filled in. */
function filled(item: AnyZoteroItem): AnyZoteroItem {
    return {
        ...item,
        data: fillOmittedFields(
            item.data as unknown as Record<string, unknown>,
        ),
    } as unknown as AnyZoteroItem;
}

/**
 * Desktop Zotero's Local API (`127.0.0.1:23119/api`) as a backend.
 *
 * It differs from the Web API in what the sync engine sees through the
 * interface: no `deleted` (a complete listing shows deletions), no account
 * key (reads need none; writes need a key the user grants in Zotero), versions
 * of its own (the database is named for the Zotero database, so they never
 * meet the Web's), and empty text fields left out (filled in on every item
 * it answers with, fetched or written).
 *
 * Every answer must come from the connection's Zotero database: one from
 * another (the user switched Zotero's data directory) fails with
 * SERVER_MISMATCH, so its versions never mix with the stored ones.
 */
export class LocalBackend implements Backend {
    readonly kind = "local";
    /** The key Zotero refused, until another one comes. */
    private refusedKey: string | null = null;

    constructor(private readonly options: LocalBackendOptions) {}

    get capabilities(): BackendCapabilities {
        const key = this.options.apiKey();
        return {
            write: key !== "" && key !== this.refusedKey,
            files: true,
            groups: true,
            groupAccess: false,
        };
    }

    async account(signal?: AbortSignal): Promise<AccountFacts> {
        const response = await this.send(
            { method: "GET", path: "/users/0/groups" },
            "Listing the groups",
            signal,
        );
        const rows = (await response.json()) as {
            id: number;
            version: number;
            data?: { name?: string; description?: string };
        }[];
        const groups = rows.map((row): ZoteroGroup => ({
            id: row.id,
            version: row.version,
            name: row.data?.name ?? `Group ${row.id}`,
            description: row.data?.description ?? "",
            // The Local API says nothing of a group's settings.
            owner: 0,
            type: "",
            url: "",
            libraryEditing: "",
            libraryReading: "",
            fileEditing: "",
        }));
        return {
            userID: alternateUserID(response.headers.get("Link")),
            username: "",
            displayName: "",
            // Everything is readable; writes are Zotero's to refuse (a
            // read-only group answers 403).
            access: {
                user: { library: true, files: true, notes: true, write: true },
                groups: { all: { library: true, write: true } },
            },
            groups,
        };
    }

    itemVersions(
        library: LibraryRef,
        since: number,
        signal?: AbortSignal,
    ): Promise<VersionListing> {
        return this.listing(library, "items", since, signal);
    }

    collectionVersions(
        library: LibraryRef,
        since: number,
        signal?: AbortSignal,
    ): Promise<VersionListing> {
        return this.listing(library, "collections", since, signal);
    }

    async items(
        library: LibraryRef,
        keys: string[],
        options: { csljson: boolean },
        signal?: AbortSignal,
    ): Promise<Fetched<AnyZoteroItem>> {
        const include = options.csljson ? "data,csljson" : undefined;
        const response = await this.send(
            {
                method: "GET",
                path: `${libraryPath(library)}/items`,
                query: {
                    itemKey: keys.join(","),
                    includeTrashed: 1,
                    include,
                },
            },
            "Fetching items",
            signal,
        );
        const objects = (await response.json()) as AnyZoteroItem[];
        objects.push(
            ...(await this.trashed<AnyZoteroItem>(
                library,
                "items",
                keys,
                objects,
                include,
                signal,
            )),
        );
        return {
            version: versionOf(response, "Fetching items"),
            objects: objects.map(filled),
        };
    }

    async collections(
        library: LibraryRef,
        keys: string[],
        signal?: AbortSignal,
    ): Promise<Fetched<ZoteroCollection>> {
        const response = await this.send(
            {
                method: "GET",
                path: `${libraryPath(library)}/collections`,
                query: { collectionKey: keys.join(","), includeTrashed: 1 },
            },
            "Fetching collections",
            signal,
        );
        const objects = (await response.json()) as ZoteroCollection[];
        objects.push(
            ...(await this.trashed<ZoteroCollection>(
                library,
                "collections",
                keys,
                objects,
                undefined,
                signal,
            )),
        );
        return {
            version: versionOf(response, "Fetching collections"),
            objects: objects.map((collection) => ({
                ...collection,
                data: {
                    ...collection.data,
                    parentCollection: collection.data.parentCollection ?? false,
                    relations: collection.data.relations ?? {},
                },
            })),
        };
    }

    async writeItems(
        library: LibraryRef,
        objects: unknown[],
        ifUnmodifiedSinceVersion: number,
        signal?: AbortSignal,
    ): Promise<{ version: number; response: WriteResponse }> {
        const response = await this.send(
            {
                method: "POST",
                path: `${libraryPath(library)}/items`,
                body: objects,
                ifUnmodifiedSinceVersion,
            },
            "Uploading items",
            signal,
        );
        const body = (await response.json()) as WriteResponse;
        return {
            version: versionOf(response, "Uploading items"),
            // A written item replaces the stored one, as a fetched one does.
            response: {
                ...body,
                successful: Object.fromEntries(
                    Object.entries(body.successful ?? {}).map(
                        ([slot, item]) => [slot, filled(item)],
                    ),
                ),
            },
        };
    }

    async deleteItems(
        library: LibraryRef,
        keys: string[],
        ifUnmodifiedSinceVersion: number,
        signal?: AbortSignal,
    ): Promise<{ version: number }> {
        const response = await this.send(
            {
                method: "DELETE",
                path: `${libraryPath(library)}/items`,
                query: { itemKey: keys.join(",") },
                ifUnmodifiedSinceVersion,
            },
            "Deleting items",
            signal,
        );
        return { version: versionOf(response, "Deleting items") };
    }

    /**
     * The asked-for objects a key-filtered list left out, one by one. Zotero
     * leaves trashed objects (and items under a trashed parent) out of a
     * list by key even with `includeTrashed=1`, though its versions list
     * has them (measured on Zotero 10.0.10, 2026-12-06); a single fetch
     * returns them. One gone since the listing (404) is skipped, as a list
     * would. A single fetch's `Last-Modified-Version` is the object's, so
     * the list's version stands for the library.
     */
    private async trashed<T extends { key: string }>(
        library: LibraryRef,
        kind: "items" | "collections",
        keys: string[],
        found: T[],
        include: string | undefined,
        signal?: AbortSignal,
    ): Promise<T[]> {
        const have = new Set(found.map((object) => object.key));
        const out: T[] = [];
        for (const key of keys) {
            if (have.has(key)) continue;
            try {
                const response = await this.send(
                    {
                        method: "GET",
                        path: `${libraryPath(library)}/${kind}/${key}`,
                        query: { include },
                    },
                    kind === "items"
                        ? "Fetching a trashed item"
                        : "Fetching a trashed collection",
                    signal,
                );
                out.push((await response.json()) as T);
            } catch (error) {
                if (statusOf(error) === 404) continue;
                throw error;
            }
        }
        return out;
    }

    private async listing(
        library: LibraryRef,
        kind: "items" | "collections",
        since: number,
        signal?: AbortSignal,
    ): Promise<VersionListing> {
        const action =
            kind === "items"
                ? "Listing item versions"
                : "Listing collection versions";
        const response = await this.send(
            {
                method: "GET",
                path: `${libraryPath(library)}/${kind}`,
                query: {
                    format: "versions",
                    includeTrashed: 1,
                    since: since > 0 ? since : undefined,
                },
            },
            action,
            signal,
        );
        const version = versionOf(response, action);
        const versions = (await response.json()) as Record<string, number>;
        return { version, versions };
    }

    /**
     * Sends one request; resolves with a 2xx answer from the connection's
     * Zotero database, else rejects with a ZotFlowError carrying the status.
     */
    private async send(
        request: Request,
        action: string,
        signal?: AbortSignal,
    ): Promise<Response> {
        if (signal?.aborted) throw new Error("Aborted");
        const write = request.method !== "GET";
        const key = this.options.apiKey();
        const headers: Record<string, string> = { ...LOCAL_HEADERS };
        if (write) {
            headers["Zotero-Server-ID"] = this.options.serverID;
            headers["Zotero-API-Key"] = key;
        }
        if (request.ifUnmodifiedSinceVersion !== undefined) {
            headers["If-Unmodified-Since-Version"] = String(
                request.ifUnmodifiedSinceVersion,
            );
        }
        let body: string | undefined;
        if (request.body !== undefined) {
            headers["Content-Type"] = "application/json";
            body = JSON.stringify(request.body);
        }

        let response: Response;
        try {
            response = await waitAtMost(
                this.options.fetch(localUrl(request.path, request.query), {
                    method: request.method,
                    headers,
                    body,
                }),
                { ms: REQUEST_TIMEOUT_MS, signal },
            );
        } catch {
            if (signal?.aborted) throw new Error("Aborted");
            throw new ZotFlowError(
                ZotFlowErrorCode.NETWORK_ERROR,
                CONTEXT,
                `${action}: desktop Zotero did not answer. Is it running?`,
            );
        }
        if (signal?.aborted) throw new Error("Aborted");

        const serverID = response.headers.get("Zotero-Server-ID");
        if (serverID !== null && serverID !== this.options.serverID) {
            throw new ZotFlowError(
                ZotFlowErrorCode.SERVER_MISMATCH,
                CONTEXT,
                `${action}: desktop Zotero now answers from another database. Its data is not mixed into this one; choose the Zotero connection again in ZotFlow's settings.`,
                { status: response.status },
            );
        }
        if (response.ok) {
            // Zotero names its database on every answer; without it this is
            // another program's.
            if (serverID === null) {
                throw new ZotFlowError(
                    ZotFlowErrorCode.PARSE_ERROR,
                    CONTEXT,
                    `${action}: the answer does not name a Zotero database, so it may not come from Zotero`,
                );
            }
            return response;
        }

        const status = response.status;
        const text = await response.text().catch(() => "");
        if (status === 401 && write) {
            if (this.refusedKey !== key) {
                this.refusedKey = key;
                this.options.log(
                    "warn",
                    "Zotero did not accept the write key; uploads stop until ZotFlow is authorized again",
                );
                this.options.onWriteRefused?.();
            }
            throw new ZotFlowError(
                ZotFlowErrorCode.AUTH_INVALID,
                CONTEXT,
                `${action}: Zotero has not given ZotFlow write permission (401)`,
                { status },
            );
        }
        if (status === 403 && /not enabled/i.test(text)) {
            throw new ZotFlowError(
                ZotFlowErrorCode.CONFIG_MISSING,
                CONTEXT,
                `${action}: ${LOCAL_API_OFF}`,
                { status },
            );
        }
        if (status === 403) {
            throw new ZotFlowError(
                ZotFlowErrorCode.AUTH_INVALID,
                CONTEXT,
                `${action}: Zotero refused (403${text ? `: ${text.slice(0, 120)}` : ""})`,
                { status },
            );
        }
        throw new ZotFlowError(
            ZotFlowErrorCode.NETWORK_ERROR,
            CONTEXT,
            `${action} (${status}${text ? `: ${text.slice(0, 120)}` : ""})`,
            { status },
        );
    }
}

function libraryPath(library: LibraryRef): string {
    return library.type === "user"
        ? `/users/${library.id}`
        : `/groups/${library.id}`;
}

/** A Local API URL; `undefined` query values are left out. */
export function localUrl(
    path: string,
    query: Record<string, string | number | undefined> = {},
): string {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(query)) {
        if (value !== undefined) params.set(name, String(value));
    }
    const search = params.toString();
    return `${LOCAL_API_ROOT}${path}${search ? `?${search}` : ""}`;
}

function statusOf(error: unknown): number | undefined {
    if (!ZotFlowError.isZotFlowError(error)) return undefined;
    const status = (error.data as { status?: unknown } | undefined)?.status;
    return typeof status === "number" ? status : undefined;
}

/** The library version an answer states; without one it is not trusted. */
function versionOf(response: Response, action: string): number {
    const stated = response.headers.get("Last-Modified-Version");
    const version = Number(stated);
    if (stated === null || stated === "" || !Number.isFinite(version))
        throw missingVersion(CONTEXT, action);
    return version;
}

/**
 * The zotero.org user a Local API answer names in its `alternate` link
 * (`https://www.zotero.org/users/<id>/…`); 0 when Zotero is signed in to
 * no account (decision of 2026-12-06: the personal library is then 0).
 */
export function alternateUserID(link: string | null): number {
    const match =
        /<https:\/\/www\.zotero\.org\/users\/(\d+)[^>]*>;\s*rel="alternate"/.exec(
            link ?? "",
        );
    return match ? Number(match[1]) : 0;
}

/**
 * Ask desktop Zotero which database it serves (`GET /users/0/groups`: the
 * header names the database, the alternate link the user). Rejects with
 * NETWORK_ERROR when Zotero does not answer, CONFIG_MISSING when its Local
 * API is off or missing (Zotero 6).
 */
export async function probeLocalZotero(
    fetch: LocalFetch,
    signal?: AbortSignal,
): Promise<LocalZoteroFacts> {
    const action = "Looking for desktop Zotero";
    const response = await localRequest(
        (url, init) => waitAtMost(fetch(url, init), { ms: REQUEST_TIMEOUT_MS }),
        localUrl("/users/0/groups"),
        { method: "GET", headers: { ...LOCAL_HEADERS }, signal },
        action,
    );
    const serverID = response.headers.get("Zotero-Server-ID");
    if (response.ok && serverID !== null && serverID !== "") {
        return {
            serverID,
            userID: alternateUserID(response.headers.get("Link")),
        };
    }
    const text = await response.text().catch(() => "");
    throw localApiProblem(response.status, text, action);
}

/**
 * Ask desktop Zotero to let `appName` upload changes
 * (`POST /api/local/authorize`). Zotero shows the user a dialog; this
 * resolves when they answer. Rejects as `probeLocalZotero` does, and with
 * SERVER_MISMATCH when Zotero now serves another database.
 */
export async function authorizeLocal(
    fetch: LocalFetch,
    serverID: string,
    appName: string,
): Promise<LocalAuthorization> {
    const action = "Asking Zotero for write permission";
    const response = await localRequest(
        fetch,
        `${LOCAL_API_ROOT}/local/authorize`,
        {
            method: "POST",
            headers: {
                ...LOCAL_HEADERS,
                "Zotero-Server-ID": serverID,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({ appName }),
        },
        action,
    );
    if (response.ok) {
        const body = (await response.json()) as {
            key?: unknown;
            remember?: unknown;
        };
        if (typeof body.key !== "string" || body.key === "") {
            throw new ZotFlowError(
                ZotFlowErrorCode.NETWORK_ERROR,
                CONTEXT,
                `${action}: Zotero answered without a key`,
            );
        }
        return body.remember === true
            ? { status: "granted", key: body.key }
            : { status: "single-use" };
    }
    const text = await response.text().catch(() => "");
    if (response.status === 403 && /denied/.test(text)) {
        return { status: "denied" };
    }
    if (response.status === 429) {
        const wait = Number(response.headers.get("Retry-After"));
        return {
            status: "busy",
            retryAfterSeconds: Number.isFinite(wait) && wait > 0 ? wait : 60,
        };
    }
    if (response.status === 412) {
        throw new ZotFlowError(
            ZotFlowErrorCode.SERVER_MISMATCH,
            CONTEXT,
            `${action}: desktop Zotero now serves another database`,
            { status: 412 },
        );
    }
    throw localApiProblem(response.status, text, action);
}

/** One request to desktop Zotero; no answer is "Is it running?". */
async function localRequest(
    fetch: LocalFetch,
    url: string,
    init: RequestInit,
    action: string,
): Promise<Response> {
    try {
        return await fetch(url, init);
    } catch {
        throw new ZotFlowError(
            ZotFlowErrorCode.NETWORK_ERROR,
            CONTEXT,
            `${action}: desktop Zotero did not answer. Is it running?`,
        );
    }
}

/** A failed answer that is not about the key. */
function localApiProblem(
    status: number,
    text: string,
    action: string,
): ZotFlowError {
    if (status === 403 && /not enabled/i.test(text)) {
        return new ZotFlowError(
            ZotFlowErrorCode.CONFIG_MISSING,
            CONTEXT,
            `${action}: ${LOCAL_API_OFF}`,
            { status },
        );
    }
    if (status === 404) {
        return new ZotFlowError(
            ZotFlowErrorCode.CONFIG_MISSING,
            CONTEXT,
            `${action}: this Zotero has no Local API. ZotFlow needs Zotero 7 or later.`,
            { status },
        );
    }
    return new ZotFlowError(
        ZotFlowErrorCode.NETWORK_ERROR,
        CONTEXT,
        `${action} (${status}${text ? `: ${text.slice(0, 120)}` : ""})`,
        { status },
    );
}
