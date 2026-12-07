import { BaseTask } from "modules/tasks/worker";

import type { ZotFlowDB } from "modules/store/worker";
import type { Listeners } from "common/listeners";
import type { ItemIdentifier, SyncResult } from "modules/sync/core/sync";
import type { TaskStatus } from "modules/tasks/core/tasks";
import type { TaskLog } from "modules/tasks/worker";
import type { SyncEngine } from "modules/sync/worker/sync";

/** What a finished sync tells the modules that act after it (source notes). */
export interface AfterSync {
    result: SyncResult;
    /**
     * The top-level items under the changed items, each once: what a source
     * note shows. Items in the Zotero trash are left out.
     */
    noteBearingItems: ItemIdentifier[];
    signal: AbortSignal;
}

/** A tracked sync of every library, or of one. */
export class SyncTask extends BaseTask {
    constructor(
        log: TaskLog,
        private readonly store: ZotFlowDB,
        private readonly engine: SyncEngine,
        private readonly afterSync: Listeners<AfterSync>,
        private readonly libraryId?: number,
        /** Runs first: asks the server for the account as it is now. */
        private readonly beforeSync?: (signal: AbortSignal) => Promise<void>,
    ) {
        super("sync", log);
        this.displayText =
            libraryId !== undefined
                ? `Syncing Library ${libraryId}`
                : "Syncing Libraries";
        // Set from the first report on: the Sync page reads what syncs here.
        this.taskInput =
            libraryId !== undefined
                ? { library: String(libraryId), libraryId }
                : { scope: "all" };
    }

    protected async run(signal: AbortSignal): Promise<void> {
        if (this.libraryId !== undefined) {
            const lib = await this.store.libraries.get(this.libraryId);
            if (lib) {
                this.taskInput = {
                    library: lib.name,
                    libraryId: this.libraryId,
                };
                this.displayText = `Syncing: ${lib.name}`;
            }
        }

        this.reportProgress(0, 1, "Starting sync...");
        await this.beforeSync?.(signal);

        const result = await this.engine.startSync(
            signal,
            (completed, total, message) =>
                this.reportProgress(completed, total, message),
            this.libraryId,
        );

        this.result = {
            successCount: result.successCount,
            failCount: result.failCount,
            failures: result.failures.map((f) => ({
                subject: String(f.libraryID),
                message: f.message,
            })),
            warnings: result.uploadsRefused.map((f) => ({
                subject: f.name,
                message: f.message,
            })),
            details: {
                libraries: result.successCount + result.failCount,
                synced: result.successCount,
                failed: result.failCount,
                changedItems: result.changedItems.length,
                uploadsBlocked: result.uploadsBlocked.length,
                uploadsRefused: result.uploadsRefused.length,
            },
        };

        if (signal.aborted) return;
        // Listeners never fail the sync: `run` reports their errors.
        await this.afterSync.run({
            result,
            noteBearingItems: await noteBearingItems(
                this.store,
                result.changedItems,
            ),
            signal,
        });
    }

    protected override getTerminalDisplayText(status: TaskStatus): string {
        if (status === "cancelled") return "Sync — Cancelled";
        if (status === "failed") return "Sync — Failed";
        const r = this.result;
        if (r && r.failCount > 0) {
            return `Synced ${r.successCount} libraries (${r.failCount} failed)`;
        }
        return `Synced ${r?.successCount ?? 0} libraries`;
    }
}

const CHILD_TYPES = new Set(["annotation", "attachment", "note"]);
/** annotation → attachment → item, with room to spare. */
const MAX_DEPTH = 5;

/**
 * The top-level items under `changed`, each once. Annotations, attachments
 * and child notes lead to their top-level item; an orphan, a chain deeper
 * than the bound, and an item in the Zotero trash are dropped. A trashed
 * child still leads to its live parent, whose note loses the child.
 */
export async function noteBearingItems(
    store: ZotFlowDB,
    changed: ItemIdentifier[],
): Promise<ItemIdentifier[]> {
    const seen = new Set<string>();
    const out: ItemIdentifier[] = [];
    for (const { libraryID, itemKey } of changed) {
        let item = await store.items.get([libraryID, itemKey]);
        let depth = 0;
        while (
            item &&
            CHILD_TYPES.has(item.itemType) &&
            item.parentItem &&
            depth < MAX_DEPTH
        ) {
            item = await store.items.get([libraryID, item.parentItem]);
            depth++;
        }
        if (!item || CHILD_TYPES.has(item.itemType) || item.trashed) continue;
        const id = `${libraryID}:${item.key}`;
        if (seen.has(id)) continue;
        seen.add(id);
        out.push({ libraryID, itemKey: item.key });
    }
    return out;
}
