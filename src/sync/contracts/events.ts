/** The sync module's events (`AppEvents`). */
export interface SyncEvents {
    /**
     * Items of these libraries changed: a sync took changes from the server,
     * or a conflict was resolved. Views re-read what they show.
     */
    "sync.changed": { libraryIDs: number[] };
}
