import type { LibrarySyncMode } from "modules/sync/core/sync";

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
