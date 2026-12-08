import React from "react";

import { ActivityHost } from "modules/activity/main";
import { ConflictDetailsModal } from "modules/sync/main/ui/conflict-details-modal";
import {
    ConflictsView,
    useConflictCount,
} from "modules/sync/main/ui/ConflictsView";

import type { App } from "obsidian";
import type { SyncActivity } from "modules/sync/main/sync-activity";
import type {
    ConflictDetails,
    ConflictItemInfo,
} from "modules/sync/protocol/conflicts";

/**
 * The Activity Center's Conflicts page with made-up conflicts. The only page
 * with an example: the others show the test vault's own data, but conflicts
 * of every kind are hard to come by. Resolving one does nothing.
 */
export function conflictsPage(app: App): ActivityHost {
    // What the page reads of it.
    const sync = {
        log: { log() {} },
        running: { get: () => IDLE, subscribe: () => () => {} },
        onUpdate: () => ({ dispose() {} }),
        explain: (entry: ConflictItemInfo) =>
            new ConflictDetailsModal(app, entry).open(),
        start: async () => {},
        sync: {
            libraries: async () => LIBRARIES,
            pendingWork: async () => ({ conflictCount: CONFLICTS.length }),
        },
        conflicts: {
            list: async () => CONFLICTS,
            resolve: async () => ({ status: "changed" }),
        },
        notify: { notify() {} },
        mayRecreate: async () => false,
    } as unknown as SyncActivity;

    const host = new ActivityHost(app);
    host.register({
        id: "conflicts",
        order: 0,
        label: "Conflicts",
        icon: "git-merge",
        useBadge: () => useConflictCount(sync),
        Component: () => <ConflictsView sync={sync} />,
    });
    return host;
}

const IDLE = { all: false, libraries: new Set<number>() };

const LIBRARIES = [
    { id: 1, name: "My Library" },
    { id: 2, name: "Computational Hermeneutics Reading Group" },
];

const ABSTRACT =
    "The quick brown fox jumps over the lazy dog, again and again, until both of them are tired and the dog asks for a rest.";

function details(over: Partial<ConflictDetails> = {}): ConflictDetails {
    return {
        label: "Changed on both sides",
        explanation: "Both sides changed this item after they last agreed.",
        detectedAt: "2026-12-03T08:00:00Z",
        baseVersion: 1180,
        localVersion: 1180,
        localModified: "2026-12-01T09:30:00Z",
        remoteModified: "2026-12-02T14:05:00Z",
        ...over,
    };
}

const CONFLICTS: ConflictItemInfo[] = [
    {
        libraryID: 1,
        key: "AAAA2222",
        itemType: "journalArticle",
        title: "On Foxes and Dogs: A Long Title That Does Not Fit One Line on a Phone",
        kind: "changed",
        conflictType: "update",
        syncError: "",
        summary:
            "2 fields were changed differently here and in Zotero. 2 other changes merge on their own.",
        details: details(),
        conflictFields: ["title", "abstractNote"],
        remoteVersion: 1234,
        fields: [
            {
                field: "title",
                baseValue: "On foxes and dogs",
                localValue:
                    "On Foxes and Dogs: A Long Title That Does Not Fit One Line on a Phone",
                remoteValue: "On Foxes and Dogs (2nd Edition)",
                merge: "conflict",
            },
            {
                field: "abstractNote",
                baseValue: ABSTRACT,
                localValue: `${ABSTRACT} The fox agrees.`,
                remoteValue: ABSTRACT.replace("quick brown", "brown, quick"),
                merge: "conflict",
            },
            {
                field: "tags",
                baseValue: "foxes",
                localValue: "foxes\nto-read",
                remoteValue: "foxes\ndogs",
                merge: "combined",
                mergedValue: "foxes\nto-read\ndogs",
            },
            {
                field: "date",
                baseValue: "2017",
                localValue: "2017",
                remoteValue: "2017-06-12",
                merge: "remote",
                mergedValue: "2017-06-12",
            },
        ],
    },
    {
        libraryID: 1,
        key: "BBBB3333",
        itemType: "note",
        title: "Reading notes",
        kind: "local-deleted",
        conflictType: "delete",
        syncError: "",
        summary:
            "You deleted this note here, but it was changed in Zotero since.",
        details: details({ label: "Deleted here" }),
        conflictFields: [],
        remoteVersion: 1240,
        fields: [
            {
                field: "note",
                baseValue: "The fox is quick.",
                remoteValue: "The fox is quick, and brown.",
            },
        ],
        outcomes: {
            "keep-local": {
                hint: "Delete in Zotero too",
                effect: "The note is deleted in Zotero on the next sync.",
                push: 1,
                pull: 0,
                loses: "the change made in Zotero",
            },
            "accept-remote": {
                hint: "Restore it here",
                effect: "The note comes back here with Zotero's text.",
                push: 0,
                pull: 1,
            },
        },
    },
    {
        libraryID: 2,
        key: "CCCC4444",
        itemType: "note",
        title: "A very long meeting note",
        kind: "refused",
        conflictType: "push",
        syncError: "",
        summary:
            "Zotero refused to save the changes made here: the note is too long.",
        details: details({
            label: "Refused by Zotero",
            serverError: "413: Note too long",
        }),
        conflictFields: [],
        remoteVersion: 990,
        fields: [
            {
                field: "note",
                baseValue: "Agenda",
                localValue: "Agenda, and everything that was said",
                remoteValue: "Agenda",
            },
        ],
        outcomes: {
            "keep-local": {
                hint: "Send it again",
                effect: "The next sync sends the note again.",
                push: 1,
                pull: 0,
            },
            "accept-remote": {
                hint: "Take Zotero's copy",
                effect: "Your changes here are replaced.",
                push: 0,
                pull: 1,
                loses: "the changes made here",
            },
        },
    },
];
