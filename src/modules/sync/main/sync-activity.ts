import { ConflictDetailsModal } from "modules/sync/main/ui/conflict-details-modal";
import { confirmRecreate } from "modules/sync/main/ui/recreate-dialog";
import { syncNotices } from "modules/sync/main/notices";
import { RunningSyncs } from "modules/sync/main/running-syncs";
import { onTaskFinished, TaskMonitor } from "modules/tasks/main";
import { errorMessage, ZotFlowError, ZotFlowErrorCode } from "common/error";
import { Disposer, toDisposable } from "common/lifecycle";

import type { App } from "obsidian";
import type { Logger, Notifier, PendingEdits } from "app/main/context";
import type { Disposable } from "common/lifecycle";
import type { AsyncFacade } from "app/protocol/connection";
import type { ConflictsFacade, SyncFacade } from "modules/sync/protocol/rpc";
import type { ConflictItemInfo } from "modules/sync/protocol/conflicts";
import type { TaskEvents } from "modules/tasks/main";
import type { TasksFacade } from "modules/tasks/protocol/rpc";

export interface SyncActivityDeps {
    app: App;
    sync: AsyncFacade<SyncFacade>;
    conflicts: AsyncFacade<ConflictsFacade>;
    /** Whether the open connection is to desktop Zotero. */
    onDesktopZotero: () => Promise<boolean>;
    tasks: Pick<AsyncFacade<TasksFacade>, "list">;
    events: TaskEvents;
    pendingEdits: PendingEdits;
    log: Logger;
    notify: Notifier;
}

/** What an update may have changed, besides what is stored here. */
export interface SyncUpdate {
    /** What a sync would download too: a sync finished, a sync mode or the connection changed. */
    remote: boolean;
    /** Another connection serves: what was read before is not its data. */
    connection?: boolean;
}

type UpdateListener = (update: SyncUpdate) => void;

/**
 * Sync as the main thread uses it: starting a sync, the notices of a
 * finished one, and what the Sync and Conflicts pages read and watch.
 */
export class SyncActivity implements Disposable {
    readonly log: Logger;
    readonly notify: Notifier;
    /** What syncs now. */
    readonly running: RunningSyncs;
    private readonly listeners = new Set<UpdateListener>();
    private readonly disposer: Disposer;

    constructor(private readonly deps: SyncActivityDeps) {
        this.log = deps.log;
        this.notify = deps.notify;
        this.disposer = new Disposer((error) =>
            deps.log.log("error", "Disposing failed", "Sync", error),
        );
        const monitor = this.disposer.add(
            new TaskMonitor({
                events: deps.events,
                list: () => deps.tasks.list(),
                log: deps.log,
            }),
        );
        this.running = this.disposer.add(new RunningSyncs(monitor));
        this.disposer.add(
            onTaskFinished(deps.events, "sync", (task) => {
                for (const notice of syncNotices(task)) {
                    deps.notify.notify(notice.type, notice.message);
                }
                this.updated({ remote: true });
            }),
        );
        this.disposer.add(deps.events.on("sync.changed", () => this.updated()));
        this.disposer.add(
            // A library no longer ignored has changes to ask for.
            deps.events.on("library.changed", ({ cause }) =>
                this.updated({ remote: cause === "modes" }),
            ),
        );
        this.disposer.add(
            deps.events.on("app.connectionChanged", () =>
                this.updated({ remote: true, connection: true }),
            ),
        );
    }

    get sync(): AsyncFacade<SyncFacade> {
        return this.deps.sync;
    }

    get conflicts(): AsyncFacade<ConflictsFacade> {
        return this.deps.conflicts;
    }

    /**
     * Start a sync of every library, or of one, once the edits open editors
     * still hold back are written: a sync must not upload an older state
     * than the one on screen. Tells the user whether it started. Every sync
     * the user starts goes through here.
     */
    async start(libraryID?: number): Promise<void> {
        const { pendingEdits, sync, log, notify } = this.deps;
        try {
            await this.running.during(libraryID, async () => {
                await pendingEdits.flushAll();
                await sync.sync(libraryID);
            });
            notify.notify("success", "Sync started.");
        } catch (error) {
            log.log("error", "Starting a sync failed", "Sync", error);
            notify.notify(
                "error",
                ZotFlowError.isZotFlowError(error) &&
                    error.code === ZotFlowErrorCode.NOT_CONNECTED
                    ? "Connect to Zotero first."
                    : `The sync could not start: ${errorMessage(error)}`,
            );
        }
    }

    /** Show why `entry` is a conflict. */
    explain(entry: ConflictItemInfo): void {
        new ConflictDetailsModal(this.deps.app, entry).open();
    }

    /**
     * Whether to go ahead and create again what was deleted in Zotero. On
     * desktop Zotero the user is asked (see `confirmRecreate`).
     */
    async mayRecreate(): Promise<boolean> {
        return (
            !(await this.deps.onDesktopZotero()) ||
            (await confirmRecreate(this.deps.app))
        );
    }

    /**
     * Call `listener` when what the pages show may have changed: a sync
     * finished, something stored, a library or the connection changed, or a
     * page found its data out of date (`updated`).
     */
    onUpdate(listener: UpdateListener): Disposable {
        this.listeners.add(listener);
        return toDisposable(() => {
            this.listeners.delete(listener);
        });
    }

    dispose(): void {
        this.disposer.dispose();
        this.listeners.clear();
    }

    /** Have everything that shows sync data read it again. */
    updated(update: SyncUpdate = { remote: false }): void {
        for (const listener of [...this.listeners]) {
            try {
                listener(update);
            } catch (error) {
                this.deps.log.log(
                    "error",
                    "A sync listener failed",
                    "Sync",
                    error,
                );
            }
        }
    }
}
