import type { ItemDataJSON, SyncConflictKind } from "modules/store/core/schema";

export type { FieldChoice } from "modules/store/core/decide";

/** Discriminator for conflict resolution strategy. */
export type ConflictAction = "keep-local" | "accept-remote";

/**
 * Every way the Activity Center resolves a conflict. The `-copy` variants
 * exist for an item changed on both sides only: one side's copy whole, so
 * the other side's changes that did not conflict are given up too.
 */
export type ConflictResolution =
    ConflictAction | "keep-local-copy" | "accept-remote-copy";

/**
 * The conflict the user decided on, as it was shown to them. If it is of
 * another kind or in another group by now, the decision does not apply.
 */
export type ShownConflict = Pick<
    ConflictItemInfo,
    "libraryID" | "key" | "kind" | "group"
>;

/**
 * What became of a resolution. `changed`: the conflict is no longer the one
 * shown (another kind or group, or gone), so nothing was written; list the
 * conflicts again and let the user decide anew.
 */
export interface ResolveResult {
    status: "resolved" | "changed";
}

/** Where a merge takes a field from. */
export type FieldMerge =
    /** Changed here only: the local value, uploaded. */
    | "local"
    /** Changed in Zotero only: the remote value, taken here. */
    | "remote"
    /** Both sides' changes combined (tags, collections, relations). */
    | "combined"
    /** Changed differently on both sides: the user picks. */
    | "conflict";

/** A single field-level diff entry */
export interface FieldDiff {
    field: string;
    /** Undefined when the local side does not exist (deleted here). */
    localValue?: string;
    /** Undefined when the remote side does not exist (deleted in Zotero). */
    remoteValue?: string;
    /** The value both sides started from, when it is known. */
    baseValue?: string;
    /** `changed` conflicts only: where a resolution takes the field from (`conflict`: the side chosen). */
    merge?: FieldMerge;
    /** `changed` conflicts only: the value both resolutions keep for a field that did not conflict. */
    mergedValue?: string;
    /** The values are raw HTML (a Markdown conversion failed): shown as they are, not diffed. */
    noDiff?: true;
}

/** What one resolution of a conflict that is not `changed` does. */
export interface ResolutionOutcome {
    /** A few words on what happens, for the option itself. */
    hint: string;
    /** A sentence on what happens. */
    effect: string;
    /** Objects sent to Zotero on the next sync. */
    push: number;
    /** Objects changed or removed here to match Zotero. */
    pull: number;
    /** What is lost, if anything. */
    loses?: string;
}

/** Why a conflict exists, for the UI. */
export interface ConflictDetails {
    /** A short label for the kind. */
    label: string;
    /** Why ZotFlow could not settle it alone. */
    explanation: string;
    detectedAt: string;
    /** The server version both sides started from (none: no common base). */
    baseVersion?: number;
    /** The server version this device's copy is from (0: never uploaded). */
    localVersion: number;
    localModified?: string;
    remoteModified?: string;
    /** The server's answer, for a refused write. */
    serverError?: string;
    parent?: { key: string; title: string };
    /** The topmost item deleted in Zotero, for a member of a deletion group. */
    groupRoot?: { key: string; title: string };
}

/** The kind of conflict as the UI groups it (derived from `kind`). */
export type ItemConflictType =
    | "update" // both sides changed
    | "delete" // deleted on one side, changed on the other
    | "push"; // the server refused the write

/** Full detail of a single item-level sync conflict. */
export interface ConflictItemInfo {
    libraryID: number;
    key: string;
    itemType: string;
    title: string;
    kind: SyncConflictKind;
    conflictType: ItemConflictType;
    /** A sentence on what happened, for the UI. */
    syncError: string;
    /** One or two sentences on what happened to this item, for the panel. */
    summary: string;
    details: ConflictDetails;
    fields: FieldDiff[];
    /** The fields changed differently on both sides: Keep Local keeps the local value of these. */
    conflictFields: string[];
    /** The local side (`{ deleted: true }` when deleted here). */
    localData?: ItemDataJSON;
    /** The remote side (`{ deleted: true }` when deleted in Zotero). */
    remoteData?: ItemDataJSON;
    /** The server version the remote side is from (0: none). */
    remoteVersion: number;
    /** The remote-deletion group (its root key); resolving one member resolves them all. */
    group?: string;
    groupSize?: number;
    /** Conflicts other than `changed`: what each resolution does. */
    outcomes?: Record<ConflictAction, ResolutionOutcome>;
    /** Why Keep Local is unavailable, if it is: an orphan that is not a note. */
    keepLocalBlocked?: string;
    /** Why Accept Remote is unavailable, if it is. */
    acceptRemoteBlocked?: string;
}
