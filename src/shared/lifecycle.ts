/**
 * Ownership of resources across the new layout. Every factory returns
 * something with `dispose()`; whoever created it disposes it, once, in the
 * reverse order of creation.
 */

/** Something that holds resources and releases them when disposed. */
export interface Disposable {
    dispose(): void;
}

/** A Disposable, or a bare cleanup function. */
export type Teardown = Disposable | (() => void);

/**
 * Collects teardowns and runs them in reverse order of addition.
 *
 * `dispose()` runs each teardown once; one that throws does not stop the
 * rest, its error goes to `onError`. A teardown added after disposal runs at
 * once, so a late registration can never leak.
 */
export class Disposer implements Disposable {
    private readonly teardowns: Teardown[] = [];
    private _disposed = false;

    constructor(private readonly onError: (error: unknown) => void) {}

    get disposed(): boolean {
        return this._disposed;
    }

    add<T extends Teardown>(teardown: T): T {
        if (this._disposed) {
            this.run(teardown);
        } else {
            this.teardowns.push(teardown);
        }
        return teardown;
    }

    dispose(): void {
        if (this._disposed) return;
        this._disposed = true;
        while (this.teardowns.length > 0) {
            const teardown = this.teardowns.pop();
            if (teardown !== undefined) this.run(teardown);
        }
    }

    private run(teardown: Teardown): void {
        try {
            if (typeof teardown === "function") teardown();
            else teardown.dispose();
        } catch (error) {
            this.onError(error);
        }
    }
}

/** A Disposable that runs `fn` once. */
export function toDisposable(fn: () => void): Disposable {
    let done = false;
    return {
        dispose() {
            if (done) return;
            done = true;
            fn();
        },
    };
}
