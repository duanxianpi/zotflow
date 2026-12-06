/** How one library takes part in sync (1.x `librariesConfig[id].mode`). */
export type LibrarySyncMode = "bidirectional" | "readonly" | "ignored";

/** One item, by library and key. */
export interface ItemIdentifier {
    libraryID: number;
    itemKey: string;
}

/** One library's failure in a sync that went on with the others. */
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
}

/** One library of the account, for the main thread's mirror. */
export interface LibrarySnapshotEntry {
    libraryID: number;
    mode: LibrarySyncMode | undefined;
    hasNotesAccess: boolean;
    canWrite: boolean;
    isGroup: boolean;
}

/** One library as the settings page and the Sync page show it. */
export interface LibraryRow {
    id: number;
    type: "user" | "group";
    name: string;
    canRead: boolean;
    canWrite: boolean;
    /** The account may read notes here. */
    hasNotesAccess: boolean;
    allowedModes: LibrarySyncMode[];
    defaultMode: LibrarySyncMode;
    /** The configured mode, or the default when none is. */
    mode: LibrarySyncMode;
    /** ISO time of the last complete sync; "" when never. */
    syncedAt: string;
    /** Changes waiting to be uploaded: created and edited items, deletions (conflicts excluded). */
    pushCount: number;
    /** Conflicts to resolve; a remote deletion's members count once. */
    conflictCount: number;
}
