import { ZotFlowError, ZotFlowErrorCode } from "common/error";
import { ActivityHost } from "modules/activity/main";
import { logsPage } from "modules/log/main";
import { ConflictSelection } from "modules/sync/main/conflict-selection";
import { groupConflicts } from "modules/sync/main/conflict-entries";
import { LibraryOverview } from "modules/sync/main/library-overview";
import { ConflictDetailsModal } from "modules/sync/main/ui/conflict-details-modal";
import { conflictsPage, syncPage } from "modules/sync/main/ui/pages";
import { TaskMonitor } from "modules/tasks/main";
import { tasksPage } from "modules/tasks/main/ui/page";

import type { App } from "obsidian";
import type { LogEntry } from "modules/log/main/log-buffer";
import type { LibraryRow } from "modules/sync/protocol/libraries";
import type { SyncActivity } from "modules/sync/main/sync-activity";
import type {
    ConflictDetails,
    ConflictItemInfo,
} from "modules/sync/protocol/conflicts";
import type { ITaskInfo } from "modules/tasks/core/tasks";

/**
 * The Activity Center with made-up data, for states the test vault does not
 * have by itself: conflicts of every kind, changes to sync, tasks that run
 * or failed, a full log. Other pages need no example. Conflicts can be
 * resolved and the log cleared, until Obsidian is closed; nothing else here
 * does anything.
 */
export function activityExample(app: App): ActivityHost {
    const log = { log() {} };
    let conflicts = CONFLICTS;
    const listeners = new Set<(update: { remote: boolean }) => void>();
    const updated = () => {
        for (const listener of [...listeners]) listener({ remote: false });
    };
    // What the pages read of it.
    const sync = {
        log,
        running: { get: () => IDLE, subscribe: () => () => {} },
        onUpdate: (listener: (update: { remote: boolean }) => void) => {
            listeners.add(listener);
            return { dispose: () => void listeners.delete(listener) };
        },
        explain: (entry: ConflictItemInfo) =>
            new ConflictDetailsModal(app, entry).open(),
        start: async () => {},
        updated,
        sync: {
            libraries: async () =>
                LIBRARIES.map((library) => ({
                    ...library,
                    conflictCount: groupConflicts(conflicts, []).filter(
                        (c) => c.primary.libraryID === library.id,
                    ).length,
                })),
            countRemoteChanges: async (id: number) => (id === 1 ? 12 : 128),
        },
        conflicts: {
            list: async () => conflicts,
            resolve: async (shown: ConflictItemInfo) => {
                conflicts = conflicts.filter((c) =>
                    shown.group ? c.group !== shown.group : c.key !== shown.key,
                );
                updated();
                return { status: "resolved" };
            },
        },
        notify: { notify() {} },
        mayRecreate: async () => true,
    } as unknown as SyncActivity;
    const overview = new LibraryOverview(sync);
    const monitor = new TaskMonitor({
        events: { on: () => ({ dispose() {} }) },
        list: async () => TASKS,
        log,
    });

    const host = new ActivityHost(app);
    host.register(syncPage(sync, overview));
    host.register(conflictsPage(sync, overview, new ConflictSelection()));
    host.register(tasksPage(monitor, () => {}));
    host.register(logsPage(exampleLog()));
    return host;
}

const IDLE = { all: false, libraries: new Set<number>() };

const ago = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000).toISOString();

const LIBRARIES: LibraryRow[] = [
    {
        id: 1,
        type: "user",
        name: "My Library",
        mode: "bidirectional",
        syncedAt: ago(12),
        pushCount: 3,
        conflictCount: 3,
    },
    {
        id: 2,
        type: "group",
        name: "Computational Hermeneutics Reading Group",
        mode: "readonly",
        syncedAt: ago(60 * 26),
        pushCount: 0,
        conflictCount: 2,
    },
    {
        id: 3,
        type: "group",
        name: "Old Lab Archive",
        mode: "ignored",
        syncedAt: "",
        pushCount: 0,
        conflictCount: 0,
    },
] as LibraryRow[];

function task(
    id: string,
    displayText: string,
    started: number,
    over: Partial<ITaskInfo>,
): ITaskInfo {
    const startTime = Date.now() - started * 60_000;
    return {
        id,
        type: "sync",
        status: "completed",
        displayText,
        progress: { completed: 1, total: 1, message: "" },
        createdTime: startTime,
        startTime,
        endTime: startTime + 41_000,
        canCancel: true,
        ...over,
    };
}

const TASKS: ITaskInfo[] = [
    task("1", "Syncing: My Library", 1, {
        status: "running",
        endTime: undefined,
        progress: {
            completed: 340,
            total: 1200,
            message: "Downloading items, 340 of 1200",
        },
    }),
    task("2", "Syncing Libraries", 2, {
        status: "running",
        endTime: undefined,
        progress: { completed: 0, total: 1, message: "Starting sync..." },
    }),
    task("3", "Synced 3 libraries", 70, {
        result: {
            successCount: 3,
            failCount: 0,
            details: { changedItems: 53 },
        },
    }),
    task("4", "Sync \u2014 Failed", 95, {
        status: "failed",
        error: "Zotero answered 503: the service is not available for now",
    }),
    task("5", "Synced 2 libraries (1 failed)", 130, {
        result: {
            successCount: 2,
            failCount: 1,
            failures: [{ subject: "12345", message: "The request timed out" }],
            details: { changedItems: 1 },
        },
    }),
    task("6", "Sync \u2014 Cancelled", 60 * 26, { status: "cancelled" }),
];

/** As many entries as the log keeps. */
function exampleLog() {
    let entries: readonly LogEntry[] = [
        ...LOG,
        ...Array.from({ length: 1000 - LOG.length }, (_, i) =>
            logged(
                60 + i * 2,
                i % 3 === 0 ? "info" : "debug",
                i % 3 === 0
                    ? `Synced ${(i % 5) + 2} libraries`
                    : `Downloaded items ${i * 50} to ${i * 50 + 50}`,
                i % 3 === 0 ? "Sync" : "WebBackend",
            ),
        ),
    ];
    const listeners = new Set<() => void>();
    return {
        getEntries: () => entries,
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => void listeners.delete(listener);
        },
        clear: () => {
            entries = [];
            for (const listener of [...listeners]) listener();
        },
    };
}

function logged(
    minutes: number,
    level: LogEntry["level"],
    message: string,
    context: string,
    details?: unknown,
): LogEntry {
    return {
        id: crypto.randomUUID(),
        timestamp: Date.now() - minutes * 60_000,
        level,
        message,
        context,
        details,
    };
}

const LOG: LogEntry[] = [
    logged(1, "info", "Synced My Library", "Sync"),
    logged(
        2,
        "error",
        "Failed to load the conflicts",
        "Conflicts",
        new ZotFlowError(
            ZotFlowErrorCode.NETWORK_ERROR,
            "WebBackend",
            "Zotero answered 503: the service is not available for now",
            { url: "https://api.zotero.org/users/1/items", attempt: 3 },
        ),
    ),
    logged(
        2,
        "warn",
        "Zotero asks to wait 30 seconds before the next request",
        "WebBackend",
        { status: 429, waitSeconds: 30 },
    ),
    logged(3, "debug", "Opened the connection's database", "Connection"),
    logged(
        5,
        "warn",
        `Could not check Computational Hermeneutics Reading Group for remote changes: ${"the request to a server with a rather long name timed out, and so did the next one; ".repeat(3)}`,
        "Sync",
    ),
    logged(
        6,
        "info",
        "The API key will be verified once Zotero answers",
        "ConnectionManager",
    ),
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
                loses: "The changes made in Zotero are lost.",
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
                loses: "The changes made here are lost.",
            },
        },
    },
    ...deletedTogether(),
    {
        libraryID: 1,
        key: "DDDD5555",
        itemType: "attachment",
        title: "scan-2019.pdf",
        kind: "refused",
        conflictType: "push",
        syncError: "",
        summary:
            "Its parent item no longer exists anywhere, so it cannot be uploaded where it belongs.",
        details: details({
            label: "Parent missing",
            localModified: undefined,
            remoteModified: undefined,
        }),
        conflictFields: [],
        remoteVersion: 0,
        fields: [],
        keepLocalBlocked:
            "Its parent item no longer exists; only a note can be kept on its own.",
        outcomes: {
            "keep-local": {
                hint: "Keep it as a standalone note",
                effect: "",
                push: 1,
                pull: 0,
            },
            "accept-remote": {
                hint: "Remove it here",
                effect: "The item is removed here.",
                push: 0,
                pull: 1,
                loses: "Zotero has no copy of it: the item is lost.",
            },
        },
    },
];

/** A book deleted in Zotero with what was under it. */
function deletedTogether(): ConflictItemInfo[] {
    const member = (
        key: string,
        over: Partial<ConflictItemInfo>,
        parent?: string,
    ): ConflictItemInfo => ({
        libraryID: 2,
        key,
        itemType: "book",
        title: "A Field Guide to Foxes",
        kind: "remote-deleted",
        conflictType: "delete",
        syncError: "",
        summary: "",
        details: details({
            label: "Deleted in Zotero",
            localModified: ago(90),
            remoteModified: undefined,
            ...(parent
                ? { parent: { key: parent, title: "A Field Guide to Foxes" } }
                : {}),
        }),
        conflictFields: [],
        remoteVersion: 0,
        fields: [],
        group: "EEEE6666",
        groupSize: 3,
        outcomes: {
            "keep-local": {
                hint: "Re-create it in Zotero",
                effect: "The item is re-created in Zotero from the copy here, together with the 2 other items deleted with it.",
                push: 3,
                pull: 0,
            },
            "accept-remote": {
                hint: "Remove it here too",
                effect: "The item is removed here, together with the 2 other items deleted with it, with everything under it.",
                push: 0,
                pull: 3,
                loses: "The changes made here are lost.",
            },
        },
        ...over,
    });
    return [
        member("EEEE6666", {}),
        member(
            "FFFF7777",
            {
                itemType: "note",
                title: "Chapter 6, questions for the seminar",
                fields: [
                    {
                        field: "note",
                        baseValue: "Why do foxes jump?",
                        localValue:
                            "Why do foxes jump? What does the dog say to that?",
                    },
                    {
                        field: "tags",
                        baseValue: "seminar",
                        localValue: "seminar\nteaching",
                    },
                ],
            },
            "EEEE6666",
        ),
        member(
            "GGGG8888",
            { itemType: "attachment", title: "field-guide.pdf" },
            "EEEE6666",
        ),
    ];
}
