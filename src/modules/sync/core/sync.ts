/** How one library takes part in sync (1.x `librariesConfig[id].mode`). */
export type LibrarySyncMode = "bidirectional" | "readonly" | "ignored";

/** One item, by library and key. */
export interface ItemIdentifier {
    libraryID: number;
    itemKey: string;
}

/** What went wrong in one library of a sync that went on with the others. */
export interface LibraryFailure {
    libraryID: number;
    name: string;
    message: string;
}

/** What one sync did. */
export interface SyncResult {
    /** Libraries synced to the end. */
    successCount: number;
    /** Libraries whose sync failed; the others went on. */
    failCount: number;
    failures: LibraryFailure[];
    /** Items a download added, changed or removed under (for source notes). */
    changedItems: ItemIdentifier[];
    syncedLibraryIDs: number[];
    /**
     * Libraries whose changes wait because the backend may not write
     * (desktop Zotero has not allowed ZotFlow to upload).
     */
    uploadsBlocked: number[];
    /** Libraries the server takes no changes to now; theirs wait. */
    uploadsRefused: LibraryFailure[];
}
