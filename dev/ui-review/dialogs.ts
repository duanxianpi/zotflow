import { confirmLeave } from "modules/connection/main/ui/leave-dialog";
import { ConflictDetailsModal } from "modules/sync/main/ui/conflict-details-modal";

import type { App } from "obsidian";
import type { SyncConflictKind } from "modules/store/core/schema";
import type {
    ConflictDetails,
    ConflictItemInfo,
} from "modules/sync/protocol/conflicts";

/** One dialog of the plugin and the cases worth looking at. */
export interface DialogExamples {
    name: string;
    /** The file that makes it, from src/. */
    file: string;
    /** Opens the real dialog with made-up data; its buttons do nothing. */
    cases: Record<string, (app: App) => void>;
}

/**
 * Dialogs that need no example: opening them is part of everyday use.
 * Every other file that makes a dialog must be in DIALOGS
 * (scripts/ui-review.test.mjs).
 */
export const OPENED_ANY_TIME = ["modules/activity/main/ui/modal.tsx"];

export const DIALOGS: DialogExamples[] = [
    {
        name: "Switch connection?",
        file: "modules/connection/main/ui/leave-dialog.ts",
        cases: {
            "1 change": (app) =>
                void confirmLeave(app, { pushCount: 1, conflictCount: 0 }),
            "2 conflicts": (app) =>
                void confirmLeave(app, { pushCount: 0, conflictCount: 2 }),
            "Changes and conflicts": (app) =>
                void confirmLeave(app, { pushCount: 12, conflictCount: 1 }),
        },
    },
    {
        name: "Why is this a conflict?",
        file: "modules/sync/main/ui/conflict-details-modal.tsx",
        cases: {
            "Changed on both sides": conflict("changed", {
                explanation:
                    "Both sides changed this item after they last agreed. ZotFlow merges changes to different fields on its own, but 2 fields were changed differently on each side, and only you can say which version is right.",
                baseVersion: 1180,
                localVersion: 1180,
                localModified: "2026-12-01T09:30:00Z",
                remoteModified: "2026-12-02T14:05:00Z",
            }),
            "Created on both sides": conflict("changed", {
                explanation:
                    "This item was created here, and Zotero already has an item with the same key. With no common starting point, ZotFlow cannot tell which side changed what, so every field that differs counts as a conflict.",
                localVersion: 0,
                localModified: "2026-12-01T09:30:00Z",
                remoteModified: "2026-12-02T14:05:00Z",
            }),
            "Deleted here": conflict("local-deleted", {
                explanation:
                    "You deleted this item here, but it was changed in Zotero before the deletion reached it. Sending the deletion now would discard those changes, so ZotFlow waits for you.",
                localVersion: 1180,
                localModified: "2026-12-01T09:30:00Z",
                remoteModified: "2026-12-02T14:05:00Z",
            }),
            "Deleted in Zotero": conflict("remote-deleted", {
                explanation:
                    "This item has changes here that were never uploaded. Deleting it here would discard them, so ZotFlow waits for you.",
                baseVersion: 1180,
                localVersion: 1180,
                localModified: "2026-12-01T09:30:00Z",
            }),
            "Parent deleted in Zotero": conflict("remote-deleted", {
                explanation:
                    "Deleting “A Study of Things” in Zotero deleted everything under it, this item too. It has changes here that were never uploaded, so ZotFlow does not delete it here without asking.",
                baseVersion: 1180,
                localVersion: 1180,
                localModified: "2026-12-01T09:30:00Z",
                groupRoot: { key: "ABCD2345", title: "A Study of Things" },
            }),
            "Refused by Zotero": conflict("refused", {
                explanation:
                    "Zotero refused to save the changes made here, so ZotFlow stopped sending them. Keep Local sends them again on the next sync (fix the cause first, or Zotero refuses again); Accept Remote takes Zotero's copy.",
                baseVersion: 1180,
                localVersion: 1180,
                localModified: "2026-12-01T09:30:00Z",
                serverError: "413: Note 'A very long note…' too long",
            }),
        },
    },
];

/** The dialog reads `kind`, `remoteVersion` and `details` only. */
function conflict(
    kind: SyncConflictKind,
    details: Omit<ConflictDetails, "label" | "detectedAt">,
): (app: App) => void {
    const entry: ConflictItemInfo = {
        libraryID: 1,
        key: "EFGH6789",
        itemType: "journalArticle",
        title: "An Example Article",
        kind,
        conflictType: "update",
        syncError: "",
        summary: "",
        details: {
            label: "",
            detectedAt: "2026-12-03T08:00:00Z",
            ...details,
        },
        fields: [],
        conflictFields: [],
        remoteVersion: kind === "remote-deleted" ? 0 : 1234,
    };
    return (app) => new ConflictDetailsModal(app, entry).open();
}
