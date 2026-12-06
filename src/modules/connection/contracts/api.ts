import type {
    LocalAuthorization,
    LocalZoteroFacts,
} from "modules/backend/contracts/local";
import type { Backend } from "modules/connection/contracts/config";

/** What a verified Web API key says about itself. */
export interface WebKeyInfo {
    userID: number;
    username: string;
}

/**
 * Web API keys, in the worker's global layer: works before a connection is
 * open. The key is used for the one call and not kept.
 */
export interface WebKeysFacade {
    /** Ask Zotero whose key this is; rejects with AUTH_INVALID if no one's. */
    verify(apiKey: string): Promise<WebKeyInfo>;
}

/**
 * Desktop Zotero, in the worker's global layer: works before a connection
 * is open.
 */
export interface LocalZoteroFacade {
    /**
     * Which database Zotero serves. Rejects with NETWORK_ERROR when Zotero
     * does not answer, CONFIG_MISSING when its Local API is off.
     */
    probe(): Promise<LocalZoteroFacts>;
    /**
     * Ask Zotero to let ZotFlow upload; Zotero asks the user. Only on the
     * user's click (decision of 2026-12-05).
     */
    authorize(serverID: string, appName: string): Promise<LocalAuthorization>;
}

/** Which database the open connection uses. */
export interface ConnectionInfo {
    backend: Backend;
    userID: number;
    /** The desktop Zotero database; `""` on the Web. */
    serverID: string;
    dbName: string;
    /** The database is 1.x's `zotflow-dev`, claimed by this vault. */
    legacyDb: boolean;
}

/** The connection's facade in the per-connection layer. */
export interface ConnectionFacade {
    info(): ConnectionInfo;
}
