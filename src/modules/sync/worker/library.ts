import { groupLibraryAccess, userLibraryAccess } from "modules/backend/worker";
import { ZotFlowError, ZotFlowErrorCode } from "common/error";

import type { LibraryAccess } from "modules/backend/worker";
import type { IDBZoteroKey } from "modules/store/core/schema";
import type { LibrarySyncMode } from "modules/sync/core/sync";
import type { LibrarySnapshotEntry } from "modules/sync/protocol/libraries";

const NO_ACCESS: LibraryAccess = { library: false, write: false, notes: false };

/**
 * Each library's sync mode and what the account may do there, for one
 * connection. Modes come from the main thread's settings (the worker never
 * reads settings, architecture decision 9); access comes from the account
 * row the last account refresh stored. A library with no mode is ignored:
 * the settings page gives each library its default mode when it lists it.
 */
export class LibraryModes {
    constructor(
        private modes: Readonly<Record<string, LibrarySyncMode>>,
        private readonly account: () => Promise<IDBZoteroKey | undefined>,
    ) {}

    /** Take the modes the main thread last pushed (`syncModes.set`). */
    setModes(modes: Readonly<Record<string, LibrarySyncMode>>): void {
        this.modes = modes;
    }

    mode(libraryID: number): LibrarySyncMode | undefined {
        return this.modes[libraryID];
    }

    /** What the account may do in a library; nothing when it is unknown. */
    async access(libraryID: number): Promise<LibraryAccess> {
        const key = await this.account();
        if (key === undefined) return NO_ACCESS;
        return accessOf(key, libraryID);
    }

    async hasNotesAccess(libraryID: number): Promise<boolean> {
        return (await this.access(libraryID)).notes;
    }

    async canWrite(libraryID: number): Promise<boolean> {
        return (await this.access(libraryID)).write;
    }

    /**
     * Whether notes and annotations may be edited here: the library syncs
     * both ways and the account may write notes.
     */
    async canEditNotes(libraryID: number): Promise<boolean> {
        if (this.mode(libraryID) !== "bidirectional") return false;
        const access = await this.access(libraryID);
        return access.notes && access.write;
    }

    /**
     * The account's libraries in the order a sync takes them: the user's
     * library, then the groups (1.x). Rejects with DB_OPEN_FAILED when the
     * account row cannot be read, AUTH_INVALID when none is stored yet.
     */
    async syncOrder(): Promise<number[]> {
        let key: IDBZoteroKey | undefined;
        try {
            key = await this.account();
        } catch (e) {
            throw ZotFlowError.wrap(
                e,
                ZotFlowErrorCode.DB_OPEN_FAILED,
                "LibraryModes",
                "Failed to query Key DB",
            );
        }
        if (key === undefined) {
            throw new ZotFlowError(
                ZotFlowErrorCode.AUTH_INVALID,
                "LibraryModes",
                "API Key not found in local DB",
            );
        }
        return [key.userID, ...(key.joinedGroups ?? [])];
    }

    /**
     * The account's libraries that are not ignored. Rejects with
     * AUTH_INVALID when no account refresh has stored the account yet.
     */
    async activeLibraryIDs(): Promise<number[]> {
        const key = await this.account();
        if (key === undefined) {
            throw new ZotFlowError(
                ZotFlowErrorCode.AUTH_INVALID,
                "LibraryModes",
                "The Zotero account is not known yet; check the connection in settings",
            );
        }
        return libraryIDsOf(key).filter((id) => {
            const mode = this.mode(id);
            return mode !== undefined && mode !== "ignored";
        });
    }

    /** Every library of the account, for the main thread's mirror. */
    async snapshot(): Promise<LibrarySnapshotEntry[]> {
        const key = await this.account();
        if (key === undefined) return [];
        return libraryIDsOf(key).map((libraryID) => {
            const access = accessOf(key, libraryID);
            return {
                libraryID,
                mode: this.mode(libraryID),
                hasNotesAccess: access.notes,
                canWrite: access.write,
                isGroup: libraryID !== key.userID,
            };
        });
    }
}

function accessOf(key: IDBZoteroKey, libraryID: number): LibraryAccess {
    return libraryID === key.userID
        ? userLibraryAccess(key)
        : groupLibraryAccess(key, libraryID);
}

/** The groups, in the order the server listed them, then the user's library (1.x's sync order). */
function libraryIDsOf(key: IDBZoteroKey): number[] {
    // Rows from before `joinedGroups` existed lack it.
    return [...(key.joinedGroups ?? []), key.userID];
}
