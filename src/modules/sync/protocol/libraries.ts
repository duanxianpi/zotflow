import type { LibraryInfo } from "modules/library/protocol/libraries";

/** One library as the Sync page shows it. */
export interface LibraryRow extends LibraryInfo {
    /** ISO time of the last complete sync; "" when never. */
    syncedAt: string;
    /** Changes waiting to be uploaded: created and edited items, deletions (conflicts excluded). */
    pushCount: number;
    /** Conflicts to resolve; a remote deletion's members count once. */
    conflictCount: number;
}
