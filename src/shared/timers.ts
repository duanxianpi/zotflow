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
