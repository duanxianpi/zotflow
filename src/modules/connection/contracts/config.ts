import type { LibrarySyncMode } from "modules/sync/contracts/sync";
import type { WebDavCredentials } from "modules/webdav/contracts/credentials";

/**
 * How this device reaches Zotero: the Web API (zotero.org), or desktop
 * Zotero's Local API on this computer.
 */
export type Backend = "web" | "local";

/**
 * What the main thread hands the worker to open a connection (architecture
 * decision 9): the worker never reads settings, and only its connection
 * layer holds credentials.
 */
export interface WebConnectionConfig {
    backend: "web";
    /** Obsidian's id of this vault; part of the database's name. */
    appId: string;
    /** The Zotero user the API key belongs to, as last verified. */
    userID: number;
    apiKey: string;
    /**
     * This vault claimed 1.x's shared `zotflow-dev` database on this device
     * and opens it instead of one named for the connection. A hint: the
     * worker checks the claim in the database itself.
     */
    legacyDb: boolean;
    /** Attachment files from WebDAV instead of Zotero storage. */
    webdav: WebDavCredentials | null;
    /**
     * Each library's sync mode (the sync settings' `librariesConfig`); a
     * library missing here is not synced. Taken in place on a change.
     */
    syncModes: Record<string, LibrarySyncMode>;
}

/**
 * A connection to desktop Zotero's Local API. It is named for the Zotero
 * database (`Zotero-Server-ID`), whose versions are its own.
 */
export interface LocalConnectionConfig {
    backend: "local";
    appId: string;
    /** The Zotero database, as last found. */
    serverID: string;
    /** The zotero.org user Zotero is signed in as; 0 for none. */
    userID: number;
    /** The key Zotero granted for uploads; `""` while none is. */
    writeKey: string;
    webdav: WebDavCredentials | null;
    syncModes: Record<string, LibrarySyncMode>;
}

export type ConnectionConfig = WebConnectionConfig | LocalConnectionConfig;
