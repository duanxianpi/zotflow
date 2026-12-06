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

/** Which database the open connection uses. */
export interface ConnectionInfo {
    userID: number;
    dbName: string;
    /** The database is 1.x's `zotflow-dev`, claimed by this vault. */
    legacyDb: boolean;
}

/** The connection's facade in the per-connection layer. */
export interface ConnectionFacade {
    info(): ConnectionInfo;
}
