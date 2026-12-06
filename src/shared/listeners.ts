import { errorMessage } from "shared/error";

/**
 * Listeners for something that happens inside one runtime: how one
 * module's code runs after another's without importing it (a sync's
 * removed items, whose files are the attachments module's). Listeners run
 * one after another; one that fails is reported and the others still run.
 */
export class Listeners<T> {
    private readonly listeners = new Set<(value: T) => Promise<void> | void>();

    constructor(
        private readonly onError: (message: string, error: unknown) => void,
    ) {}

    /** Add a listener; the returned function removes it. */
    add(listener: (value: T) => Promise<void> | void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    /** Call every listener with `value`; never rejects. */
    async run(value: T): Promise<void> {
        for (const listener of [...this.listeners]) {
            try {
                await listener(value);
            } catch (error) {
                this.onError(
                    `A listener failed: ${errorMessage(error)}`,
                    error,
                );
            }
        }
    }
}
