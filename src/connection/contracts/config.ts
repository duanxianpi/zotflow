import type { LibrarySyncMode } from "sync/contracts/sync";
import type { WebDavCredentials } from "webdav/contracts/credentials";

/** How this device reaches Zotero. Local joins with its backend. */
export type Backend = "web";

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

export type ConnectionConfig = WebConnectionConfig;
