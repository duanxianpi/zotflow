/** The connection module's events (`AppEvents`). */
export interface ConnectionEvents {
    /**
     * Desktop Zotero refused the write key (401): uploads stop until the
     * user authorizes ZotFlow again.
     */
    "connection.writeRefused": Record<string, never>;
}
