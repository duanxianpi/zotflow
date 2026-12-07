import type { LibrarySyncMode } from "modules/library/core/modes";
import type {
    LibraryInfo,
    LibrarySnapshotEntry,
} from "modules/library/protocol/libraries";

/** Who the connection's account is, as the server last said. */
export interface AccountSummary {
    userID: number;
    username: string;
    displayName: string;
    /** The libraries the account may use, groups first. */
    libraryIDs: number[];
}

/**
 * Each library's sync mode, in the global layer: the main thread's library
 * feature pushes them from its settings on every change, and every
 * connection follows them. A library with no mode syncs with its default.
 */
export interface SyncModesFacade {
    set(modes: Record<string, LibrarySyncMode>): void;
}

/** The account's libraries, in the per-connection layer. */
export interface LibrariesFacade {
    /** The libraries as the pages list them, as last stored. */
    list(): Promise<LibraryInfo[]>;
    /**
     * Ask the server who the account is and store it (groups, libraries).
     * Where Zotero asks to slow down, rejects at once with API_LIMIT, with
     * the time it takes requests again (ms) in `data.retryAt`.
     */
    refreshAccount(): Promise<AccountSummary>;
    /** Every library's mode and access, for the main thread's mirror. */
    snapshot(): Promise<LibrarySnapshotEntry[]>;
}
