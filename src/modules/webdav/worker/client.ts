import SparkMD5 from "spark-md5";

import { errorMessage, ZotFlowError, ZotFlowErrorCode } from "common/error";
import {
    escapeQuoted,
    joinUrl,
    parseDigestChallenge,
} from "modules/webdav/rules/digest";

import type { WebDavCredentials } from "modules/webdav/contracts/credentials";
import type { DigestChallenge } from "modules/webdav/rules/digest";

const CONTEXT = "WebDav";

/** `fetch` as the worker hands it out (through the main thread). */
export type WebDavFetch = (
    url: string,
    init?: RequestInit,
) => Promise<Response>;

export type WebDavLog = (
    level: "debug" | "warn",
    message: string,
    details?: Record<string, unknown>,
) => void;

function basicAuthorization(credentials: WebDavCredentials): string {
    const bytes = new TextEncoder().encode(
        `${credentials.user}:${credentials.password}`,
    );
    return `Basic ${btoa(String.fromCharCode(...bytes))}`;
}

function createCnonce(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
        "",
    );
}

/**
 * Authentication with one WebDAV server, for one set of credentials (the
 * client starts a new session when they change): Basic until the server
 * answers 401 with a Digest challenge, then Digest. A challenge is kept and
 * reused (nonces have no client-side lifetime) until the server answers 401
 * with a new one; that request is retried once.
 */
class AuthSession {
    private challenge: DigestChallenge | null = null;
    private nonceCount = 0;

    constructor(
        private readonly fetch: WebDavFetch,
        private readonly log: WebDavLog,
    ) {}

    async request(
        url: string,
        init: RequestInit,
        credentials: WebDavCredentials,
    ): Promise<Response> {
        let retried = false;
        for (;;) {
            const headers = new Headers(init.headers);
            headers.set(
                "Authorization",
                this.authorization(init.method ?? "GET", url, credentials),
            );
            const response = await this.fetch(url, { ...init, headers });
            if (response.status !== 401 || retried) return response;

            const challenge = parseDigestChallenge(
                response.headers.get("www-authenticate"),
            );
            if (challenge === null) return response;
            this.challenge = challenge;
            this.nonceCount = 0;
            retried = true;
            this.log("debug", "WebDAV Digest challenge adopted", {
                realm: challenge.realm,
                qop: challenge.qop,
                algorithm: challenge.algorithm,
                stale: challenge.stale,
            });
        }
    }

    private authorization(
        method: string,
        url: string,
        credentials: WebDavCredentials,
    ): string {
        const challenge = this.challenge;
        const target = new URL(url);
        if (challenge === null) {
            return basicAuthorization(credentials);
        }

        const digestUri = `${target.pathname}${target.search}`;
        const nonceCount = (++this.nonceCount).toString(16).padStart(8, "0");
        const cnonce = createCnonce();
        const baseHa1 = SparkMD5.hash(
            `${credentials.user}:${challenge.realm}:${credentials.password}`,
        );
        const ha1 =
            challenge.algorithm === "MD5-sess"
                ? SparkMD5.hash(`${baseHa1}:${challenge.nonce}:${cnonce}`)
                : baseHa1;
        const ha2 = SparkMD5.hash(`${method.toUpperCase()}:${digestUri}`);
        const response =
            challenge.qop === null
                ? SparkMD5.hash(`${ha1}:${challenge.nonce}:${ha2}`)
                : SparkMD5.hash(
                      `${ha1}:${challenge.nonce}:${nonceCount}:${cnonce}:${challenge.qop}:${ha2}`,
                  );

        const parts = [
            `username="${escapeQuoted(credentials.user)}"`,
            `realm="${escapeQuoted(challenge.realm)}"`,
            `nonce="${escapeQuoted(challenge.nonce)}"`,
            `uri="${escapeQuoted(digestUri)}"`,
            `response="${response}"`,
            `algorithm=${challenge.algorithm}`,
        ];
        if (challenge.opaque !== null) {
            parts.push(`opaque="${escapeQuoted(challenge.opaque)}"`);
        }
        if (challenge.qop !== null) {
            parts.push(
                `qop=${challenge.qop}`,
                `nc=${nonceCount}`,
                `cnonce="${cnonce}"`,
            );
        } else if (challenge.algorithm === "MD5-sess") {
            parts.push(`cnonce="${cnonce}"`);
        }
        return `Digest ${parts.join(", ")}`;
    }
}

/** A failed request as a ZotFlowError: auth, missing, or anything else. */
function statusError(
    status: number,
    action: string,
    url: string,
): ZotFlowError {
    if (status === 401 || status === 403) {
        return new ZotFlowError(
            ZotFlowErrorCode.AUTH_INVALID,
            CONTEXT,
            `${action}: the WebDAV server refused the user name or password (${status})`,
            { status },
        );
    }
    if (status === 404) {
        return new ZotFlowError(
            ZotFlowErrorCode.RESOURCE_MISSING,
            CONTEXT,
            `${action}: not found on the WebDAV server (404): ${url}`,
            { status },
        );
    }
    return new ZotFlowError(
        ZotFlowErrorCode.NETWORK_ERROR,
        CONTEXT,
        `${action}: the WebDAV server answered ${status}`,
        { status },
    );
}

/** A request that got no answer, as a ZotFlowError. */
function transportError(error: unknown, action: string): ZotFlowError {
    if (error instanceof ZotFlowError) return error;
    return new ZotFlowError(
        ZotFlowErrorCode.NETWORK_ERROR,
        CONTEXT,
        `${action}: ${errorMessage(error)}`,
    );
}

/**
 * Attachment files from the user's WebDAV server, where Zotero keeps them
 * as `<key>.zip` and `<key>.prop` in one folder.
 */
export class WebDavClient {
    private credentials: WebDavCredentials;
    private session: AuthSession;

    constructor(
        credentials: WebDavCredentials,
        private readonly fetch: WebDavFetch,
        private readonly log: WebDavLog,
    ) {
        this.credentials = credentials;
        this.session = new AuthSession(fetch, log);
    }

    /** Use other credentials; a Digest challenge for the old ones is dropped. */
    update(credentials: WebDavCredentials): void {
        const old = this.credentials;
        this.credentials = credentials;
        if (
            old.url !== credentials.url ||
            old.user !== credentials.user ||
            old.password !== credentials.password
        ) {
            this.session = new AuthSession(this.fetch, this.log);
        }
    }

    /** The bytes of `remotePath`, relative to the configured folder. */
    async downloadFile(remotePath: string): Promise<ArrayBuffer> {
        const url = joinUrl(this.credentials.url, remotePath);
        const action = "Downloading from WebDAV";
        const started = Date.now();
        let response: Response;
        try {
            response = await this.session.request(
                url,
                { method: "GET" },
                this.credentials,
            );
        } catch (error) {
            throw transportError(error, action);
        }
        if (!response.ok) throw statusError(response.status, action, url);
        const body = await response.arrayBuffer();
        this.log("debug", "WebDAV download finished", {
            remotePath,
            bytes: body.byteLength,
            elapsedMs: Date.now() - started,
        });
        return body;
    }

    /**
     * The size of `remotePath` (HEAD), or `null` when the server does not
     * say. On Android, `requestUrl` holds a whole body in memory, so a large
     * file is refused before it is downloaded.
     */
    async getContentLength(remotePath: string): Promise<number | null> {
        const url = joinUrl(this.credentials.url, remotePath);
        const action = "Asking WebDAV for a file's size";
        let response: Response;
        try {
            response = await this.session.request(
                url,
                { method: "HEAD" },
                this.credentials,
            );
        } catch (error) {
            throw transportError(error, action);
        }
        if (!response.ok) throw statusError(response.status, action, url);
        const raw = response.headers.get("content-length");
        const bytes = raw === null ? NaN : Number.parseInt(raw, 10);
        return Number.isFinite(bytes) ? bytes : null;
    }
}

/**
 * Check that `credentials` reach their folder: PROPFIND at depth 0, which
 * asks only about the folder itself. Rejects with AUTH_INVALID,
 * RESOURCE_MISSING (the path may just be wrong) or NETWORK_ERROR.
 */
export async function verifyWebDav(
    credentials: WebDavCredentials,
    fetch: WebDavFetch,
    log: WebDavLog,
): Promise<void> {
    const { url, user, password } = credentials;
    if (url === "" || user === "" || password === "") {
        throw new ZotFlowError(
            ZotFlowErrorCode.CONFIG_MISSING,
            CONTEXT,
            "Enter the server URL, user name and password",
        );
    }
    const action = "Checking the WebDAV server";
    let target: string;
    try {
        target = joinUrl(new URL(url).toString(), "");
    } catch {
        throw new ZotFlowError(
            ZotFlowErrorCode.CONFIG_MISSING,
            CONTEXT,
            `Not a URL: ${url}`,
        );
    }
    let response: Response;
    try {
        response = await new AuthSession(fetch, log).request(
            target,
            { method: "PROPFIND", headers: { Depth: "0" } },
            credentials,
        );
    } catch (error) {
        throw transportError(error, action);
    }
    if (response.status < 200 || response.status >= 300) {
        throw statusError(response.status, action, target);
    }
}
