import {
    groupLibraryAccess,
    NO_ACCESS,
    userLibraryAccess,
} from "modules/library/core/access";
import { effectiveMode, libraryModes } from "modules/library/core/modes";
import { storeAccount } from "modules/library/worker/account";
import { ZotFlowError, ZotFlowErrorCode } from "common/error";

import type { AccountOptions, Backend } from "modules/backend/worker";
import type { LibraryAccess } from "modules/library/core/access";
import type { LibrarySyncMode } from "modules/library/core/modes";
import type {
    LibraryInfo,
    LibrarySnapshotEntry,
} from "modules/library/protocol/libraries";
import type { SyncModes } from "modules/library/worker/modes";
import type { IDBZoteroKey } from "modules/store/core/schema";
import type { ZotFlowDB } from "modules/store/worker";

export interface LibrariesDeps {
    store: ZotFlowDB;
    backend: Pick<Backend, "account" | "capabilities">;
    /** The name the account's row is stored under. */
    accountRow: string;
    /** Each library's sync mode, as the main thread last pushed it. */
    modes: Pick<SyncModes, "current">;
    /** The account was asked for and stored. */
    onAccount?: () => void;
}

/** What the account may do in one library, and how it syncs. */
interface LibraryState {
    access: LibraryAccess;
    allowedModes: LibrarySyncMode[];
    defaultMode: LibrarySyncMode;
    mode: LibrarySyncMode;
}

/**
 * The account's libraries for one connection: which there are, what the
 * account may do in each, and how each syncs. The one place that works this
 * out, for the sync engine and the pages alike. Modes come from the main
 * thread's settings (the worker never reads settings, architecture decision
 * 9); access comes from the account row the last refresh stored. A library
 * with no mode of its own syncs with its default (`effectiveMode`). Until
 * the modes arrive every library is ignored: one of them may be.
 */
export class Libraries {
    constructor(private readonly deps: LibrariesDeps) {}

    private account(): Promise<IDBZoteroKey | undefined> {
        return this.deps.store.keys.get(this.deps.accountRow);
    }

    private state(key: IDBZoteroKey, libraryID: number): LibraryState {
        const access = accessOf(key, libraryID);
        // Else `access` is only assumed.
        const accessKnown =
            libraryID === key.userID ||
            this.deps.backend.capabilities.groupAccess;
        const choice = libraryModes(access.library, access.write, accessKnown);
        const modes = this.deps.modes.current();
        return {
            access,
            allowedModes: choice.allowed,
            defaultMode: choice.defaultMode,
            mode:
                modes === null || !libraryIDsOf(key).includes(libraryID)
                    ? "ignored"
                    : effectiveMode(modes[libraryID], choice),
        };
    }

    /** Ask the server who the account is and store it. Returns its row. */
    async refresh(
        signal?: AbortSignal,
        options?: AccountOptions,
    ): Promise<IDBZoteroKey> {
        const { store, backend, accountRow, onAccount } = this.deps;
        const row = await storeAccount(
            store,
            accountRow,
            await backend.account(signal, options),
        );
        onAccount?.();
        return row;
    }

    /** The mode a library syncs with; ignored when the account lacks it. */
    async mode(libraryID: number): Promise<LibrarySyncMode> {
        const key = await this.account();
        return key === undefined ? "ignored" : this.state(key, libraryID).mode;
    }

    /** What the account may do in a library; nothing when it is unknown. */
    async access(libraryID: number): Promise<LibraryAccess> {
        const key = await this.account();
        return key === undefined ? NO_ACCESS : accessOf(key, libraryID);
    }

    /**
     * Whether notes and annotations may be edited here: the library syncs
     * both ways and the account may write notes.
     */
    async canEditNotes(libraryID: number): Promise<boolean> {
        const key = await this.account();
        if (key === undefined) return false;
        const { mode, access } = this.state(key, libraryID);
        return mode === "bidirectional" && access.notes && access.write;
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
                "Libraries",
                "Failed to query Key DB",
            );
        }
        if (key === undefined) {
            throw new ZotFlowError(
                ZotFlowErrorCode.AUTH_INVALID,
                "Libraries",
                "API Key not found in local DB",
            );
        }
        return [key.userID, ...(key.joinedGroups ?? [])];
    }

    /**
     * The libraries as the pages list them: the user's library first (when
     * the key may read it), then each stored group.
     */
    async list(): Promise<LibraryInfo[]> {
        const key = await this.account();
        if (key === undefined) return [];
        const info = (
            id: number,
            type: LibraryInfo["type"],
            name: string,
        ): LibraryInfo => {
            const { access, ...modes } = this.state(key, id);
            return {
                id,
                type,
                name,
                canRead: access.library,
                canWrite: access.write,
                hasNotesAccess: access.notes,
                ...modes,
            };
        };

        const list: LibraryInfo[] = [];
        if (key.access?.user) {
            list.push(info(key.userID, "user", "My Library"));
        }
        for (const groupID of key.joinedGroups ?? []) {
            const group = await this.deps.store.groups.get(groupID);
            if (group !== undefined) {
                list.push(info(group.id, "group", group.name));
            }
        }
        return list;
    }

    /** Every library of the account, for the main thread's mirror. */
    async snapshot(): Promise<LibrarySnapshotEntry[]> {
        const key = await this.account();
        if (key === undefined) return [];
        return libraryIDsOf(key).map((libraryID) => {
            const { access, mode } = this.state(key, libraryID);
            return {
                libraryID,
                mode,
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

function libraryIDsOf(key: IDBZoteroKey): number[] {
    // Rows from before `joinedGroups` existed lack it.
    return [...(key.joinedGroups ?? []), key.userID];
}
