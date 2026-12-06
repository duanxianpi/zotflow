import type {
    EditFlusher,
    Logger,
    PendingEdits as PendingEditsSlot,
} from "app/main/context";

/**
 * Edits the main thread holds back while the user types (each editor
 * debounces its writes), so they can be written on demand: before a sync
 * reads the database, a sync must not upload, or a re-render overwrite, a
 * state older than what is on screen.
 *
 * Editors register a flusher while they are open (`ctx.pendingEdits`).
 */
export class PendingEdits implements PendingEditsSlot {
    private flushers = new Set<EditFlusher>();

    constructor(private readonly log: Logger) {}

    register(flush: EditFlusher): () => void {
        this.flushers.add(flush);
        return () => {
            this.flushers.delete(flush);
        };
    }

    async flushAll(): Promise<void> {
        await Promise.all(
            [...this.flushers].map(async (flush) => {
                try {
                    await flush();
                } catch (e) {
                    this.log.log(
                        "error",
                        "Failed to write a pending edit",
                        "PendingEdits",
                        e,
                    );
                }
            }),
        );
    }
}
