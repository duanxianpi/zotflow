import type { LibrarySyncMode } from "modules/library/core/modes";

/** One library of the account, for the main thread's mirror. */
export interface LibrarySnapshotEntry {
    libraryID: number;
    mode: LibrarySyncMode;
    hasNotesAccess: boolean;
    canWrite: boolean;
    isGroup: boolean;
}

/** One library of the account: what it is, and how it may sync and does. */
export interface LibraryInfo {
    id: number;
    type: "user" | "group";
    name: string;
    canRead: boolean;
    canWrite: boolean;
    /** The account may read notes here. */
    hasNotesAccess: boolean;
    allowedModes: LibrarySyncMode[];
    defaultMode: LibrarySyncMode;
    /** The mode it syncs with (`effectiveMode`). */
    mode: LibrarySyncMode;
}
