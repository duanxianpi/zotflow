/** The sync module's events (`AppEvents`). */
export interface SyncEvents {
    /**
     * What is stored of these libraries changed: items, their sync status,
     * pending deletes, conflicts or collections. Raised when the sync of a
     * library ends, also one that failed or was cancelled after storing
     * something, and when a conflict was resolved. Views re-read what they
     * show.
     */
    "sync.changed": { libraryIDs: number[] };
}
