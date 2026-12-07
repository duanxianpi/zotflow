/**
 * The library module's worker side: the account's libraries, what the
 * account may do in each, and how each syncs.
 */
import { Libraries } from "modules/library/worker/libraries";

import type { LibrariesFacade } from "modules/library/protocol/rpc";
import type { LibraryEvents } from "modules/library/protocol/events";
import type { LibrariesDeps } from "modules/library/worker/libraries";
import type { SyncModes } from "modules/library/worker/modes";

export { Libraries } from "modules/library/worker/libraries";
export type { LibrariesDeps } from "modules/library/worker/libraries";
export { createSyncModesFacade, SyncModes } from "modules/library/worker/modes";

export interface LibraryLayerDeps extends Omit<
    LibrariesDeps,
    "modes" | "onAccount"
> {
    modes: SyncModes;
    /** Raise `library.changed`. */
    changed: (change: LibraryEvents["library.changed"]) => void;
}

/** The libraries of one connection: for other worker modules, and the facade. */
export interface LibraryLayer {
    libraries: Libraries;
    facade: LibrariesFacade;
    /** Stop reporting changed modes. */
    dispose(): void;
}

/** Build the library layer of one connection. */
export function createLibraryLayer(deps: LibraryLayerDeps): LibraryLayer {
    const { changed, ...rest } = deps;
    const libraries = new Libraries({
        ...rest,
        onAccount: () => changed({ cause: "account" }),
    });
    return {
        libraries,
        facade: {
            list: () => libraries.list(),
            async refreshAccount() {
                // The user is waiting for it.
                const row = await libraries.refresh(undefined, { wait: false });
                return {
                    userID: row.userID,
                    username: row.username,
                    displayName: row.displayName,
                    libraryIDs: [...row.joinedGroups, row.userID],
                };
            },
            snapshot: () => libraries.snapshot(),
        },
        dispose: deps.modes.onChange(() => changed({ cause: "modes" })),
    };
}
