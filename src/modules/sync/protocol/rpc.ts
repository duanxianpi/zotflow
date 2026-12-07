import type {
    ConflictAction,
    ConflictItemInfo,
    ConflictResolution,
    ResolveResult,
    ShownConflict,
} from "modules/sync/protocol/conflicts";
import type { ItemDataJSON } from "modules/store/core/schema";
import type { LibraryRow } from "modules/sync/protocol/libraries";

/** Work a connection holds that only it can finish. */
export interface PendingWork {
    pushCount: number;
    conflictCount: number;
}

/** Sync, in the per-connection layer. */
export interface SyncFacade {
    /**
     * Start a sync of every library that is not ignored, or of one; returns
     * the task's id. A sync already running for the same scope is reused.
     */
    sync(libraryID?: number): string;
    /** The account's libraries and what waits in each, for the Sync page. */
    libraries(): Promise<LibraryRow[]>;
    /**
     * How many items a sync of the library would download or remove, asked
     * of the server (one versions request; two when something was deleted).
     */
    countRemoteChanges(libraryID: number): Promise<number>;
    /**
     * What waits in every stored library, the account's former groups
     * included: changes to upload and conflicts to resolve. The user is
     * told of them before a switch of connection (decision of 2026-12-07).
     */
    pendingWork(): Promise<PendingWork>;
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
