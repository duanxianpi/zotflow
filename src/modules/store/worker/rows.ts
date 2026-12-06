/** Rows only the database itself knows: no rule in core/ reads them. */

/**
 * A row of the `meta` table: facts about the database itself.
 *
 * `claim`: which vault's connection owns this database. Only 1.x's shared
 * `zotflow-dev` carries one, written by the first vault that upgraded on
 * this device (architecture decision 8); every other database is owned by
 * its name.
 */
export interface IDBMetaClaim {
    key: "claim";
    /** Obsidian's id of the claiming vault. */
    appId: string;
    userID: number;
    claimedAt: string;
}

export type IDBMetaRow = IDBMetaClaim;

/** Key-value cache entry for the CSL renderer (styles, locales, index). */
export interface IDBCslCacheEntry {
    key: string;
    value: string;
}

/** Cached attachment file bytes with metadata for LRU eviction. */
export interface IDBZoteroFile {
    libraryID: number; // Library ID (User or Group ID)
    key: string; // Zotero Item Key (itemType='attachment')
    buffer: ArrayBuffer; // File bytes (stored inline as ArrayBuffer, not Blob — see AttachmentService for the WebKit/iPadOS rationale)
    mimeType: string;
    fileName: string;
    md5: string; // File MD5 (API returned), used to determine if re-download is needed
    lastAccessedAt: string;
    size: number;
}
