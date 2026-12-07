import type {
    ConflictAction,
    ConflictItemInfo,
    ConflictResolution,
    ResolveResult,
    ShownConflict,
} from "modules/sync/protocol/conflicts";
import type { ItemDataJSON } from "modules/store/core/schema";
import type { LibrarySyncMode } from "modules/sync/core/sync";
import type {
    LibraryRow,
    LibrarySnapshotEntry,
} from "modules/sync/protocol/libraries";

/** Who the connection's account is, as the server last said. */
export interface AccountSummary {
    userID: number;
    username: string;
    displayName: string;
    /** The libraries the account may use, groups first. */
    libraryIDs: number[];
}

/** Work a connection holds that only it can finish. */
export interface PendingWork {
    pushCount: number;
    conflictCount: number;
}

/**
 * Each library's sync mode, in the global layer: the main thread's sync
 * feature pushes them from its settings on every change, and every
 * connection follows them. A library with no mode syncs with its default.
 */
export interface SyncModesFacade {
    set(modes: Record<string, LibrarySyncMode>): void;
}

/** Sync, in the per-connection layer. */
export interface SyncFacade {
    /**
     * Start a sync of every library that is not ignored, or of one; returns
     * the task's id. A sync already running for the same scope is reused.
     */
    sync(libraryID?: number): string;
    /** Ask the server who the account is and store it (groups, libraries). */
    refreshAccount(): Promise<AccountSummary>;
    /** The account's libraries, for the settings page and the Sync page. */
    libraries(): Promise<LibraryRow[]>;
    /**
     * How many items a sync of the library would download or remove, asked
     * of the server (one versions request; two when something was deleted).
     */
    countRemoteChanges(libraryID: number): Promise<number>;
    /**
     * What waits in every stored library, the account's former groups
     * included: changes to upload and conflicts to resolve. A switch of
     * connection is refused while any wait and this one can still sync
     * (decisions of 2026-12-05 and 2026-12-06).
     */
    pendingWork(): Promise<PendingWork>;
    /** Every library's mode and access, for the main thread's mirror. */
    snapshot(): Promise<LibrarySnapshotEntry[]>;
}

/** Sync conflicts, in the per-connection layer. */
export interface ConflictsFacade {
    /** Every conflict, across libraries; a deletion group's members together. */
    list(): Promise<ConflictItemInfo[]>;
    /**
     * Resolve one conflict, or a deletion group through one member, if it is
     * still the one `shown`. `merged` (Keep Local only): the data to keep,
     * chosen per field.
     */
    resolve(
        shown: ShownConflict,
        action: ConflictResolution,
        merged?: ItemDataJSON,
    ): Promise<ResolveResult>;
    /**
     * Resolve every conflict one way where that way is open, but for those
     * that change meanwhile; returns how many.
     */
    resolveAll(action: ConflictAction): Promise<number>;
}
