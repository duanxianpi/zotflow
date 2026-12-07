export type WorkerTimeout = ReturnType<typeof setTimeout>;

export function workerSetTimeout(
    callback: () => void,
    delay?: number,
): WorkerTimeout {
    const schedule = setTimeout;
    return schedule(callback, delay);
}

export function workerClearTimeout(timeout: WorkerTimeout | undefined): void {
    const clear = clearTimeout;
    clear(timeout);
}

/** Waits `ms`; rejects with "Aborted" if `signal` aborts first. */
export function abortableSleep(
    ms: number,
    signal?: AbortSignal,
): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(new Error("Aborted"));
            return;
        }
        const timer = workerSetTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            workerClearTimeout(timer);
            reject(new Error("Aborted"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

/**
 * `promise`, waited for no longer than `ms` and until `signal` aborts
 * ("Aborted"). What it stands for goes on; only its result is dropped.
 */
export function waitAtMost<T>(
    promise: Promise<T>,
    { ms, signal }: { ms?: number; signal?: AbortSignal },
): Promise<T> {
    let onAbort = () => {};
    let timer: WorkerTimeout | undefined;
    const givenUp = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(new Error("Aborted"));
        if (signal?.aborted) onAbort();
        else signal?.addEventListener("abort", onAbort, { once: true });
        if (ms !== undefined)
            timer = workerSetTimeout(
                () =>
                    reject(new Error(`No answer within ${ms / 1000} seconds`)),
                ms,
            );
    });
    return Promise.race([promise, givenUp]).finally(() => {
        workerClearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
    });
}
