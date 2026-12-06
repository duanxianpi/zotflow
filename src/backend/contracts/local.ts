/** What desktop Zotero's Local API says about itself, as plain data. */

/** Which Zotero database desktop Zotero serves, and for whom. */
export interface LocalZoteroFacts {
    /** `Zotero-Server-ID`: names the Zotero database, not the install. */
    serverID: string;
    /** The zotero.org user Zotero is signed in as; 0 for none. */
    userID: number;
}

/** What Zotero answered when asked to allow uploads. */
export type LocalAuthorization =
    /** "Always Allow": a key that lasts. */
    | { status: "granted"; key: string }
    /** "Allow": a key good for one write, which ZotFlow does not keep. */
    | { status: "single-use" }
    | { status: "denied" }
    /** Zotero allows five requests a minute; ask again after this. */
    | { status: "busy"; retryAfterSeconds: number };
