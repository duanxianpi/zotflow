import { coalesced } from "common/coalesced";
import { errorMessage, ZotFlowError, ZotFlowErrorCode } from "common/error";

/** What a `Loader` has; nothing in it is set until the first read ended. */
export interface Loaded<T> {
    /** What was read last. A failed read keeps it. */
    data: T | undefined;
    /** Why the last read failed, if it did. */
    error: string | undefined;
    /** No Zotero connection is open: nothing to read, and no error. */
    disconnected: boolean;
}

const NOTHING = { data: undefined, error: undefined, disconnected: false };

/**
 * Something a page reads from the worker and shows: the data, and why there
 * is none. "Nothing there" and "could not be read" stay apart.
 */
export class Loader<T> {
    private state: Loaded<T> = NOTHING;
    private connection = 0;
    private readonly listeners = new Set<() => void>();
    /** Read again; never rejects. Reads run one at a time (`coalesced`). */
    readonly load: () => Promise<void>;

    constructor(
        private readonly read: () => Promise<T>,
        private readonly onError: (error: unknown) => void,
    ) {
        this.load = coalesced(() => this.run());
    }

    /** The same object until something changed. */
    readonly get = (): Loaded<T> => this.state;

    readonly subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };

    /** Forget what another connection's data was; `load` follows. */
    reset(): void {
        this.connection++;
        this.set(NOTHING);
    }

    private async run(): Promise<void> {
        const connection = this.connection;
        let next: Loaded<T>;
        try {
            next = { ...NOTHING, data: await this.read() };
        } catch (error) {
            const code = ZotFlowError.isZotFlowError(error)
                ? error.code
                : undefined;
            // The connection changed meanwhile: the new one is read next.
            if (
                connection !== this.connection ||
                code === ZotFlowErrorCode.STALE_CONNECTION
            )
                return;
            if (code === ZotFlowErrorCode.NOT_CONNECTED) {
                next = { ...NOTHING, disconnected: true };
            } else {
                this.onError(error);
                next = {
                    ...NOTHING,
                    data: this.state.data,
                    error: errorMessage(error),
                };
            }
        }
        if (connection === this.connection) this.set(next);
    }

    private set(state: Loaded<T>): void {
        this.state = state;
        for (const listener of [...this.listeners]) listener();
    }
}
