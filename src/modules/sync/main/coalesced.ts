/**
 * `run`, one at a time: calls made while it runs share a single run after
 * it. Each caller gets a run that started after its call, so what a page
 * shows last is never older than the last change it heard of.
 */
export function coalesced<T>(run: () => Promise<T>): () => Promise<T> {
    let running: Promise<T> | undefined;
    let next: Promise<T> | undefined;
    const start = () => {
        next = undefined;
        const current = run();
        running = current;
        const ended = () => {
            running = undefined;
        };
        current.then(ended, ended);
        return current;
    };
    return () => {
        // Checked first: it still waits when `running` has just ended.
        if (next) return next;
        if (!running) return start();
        next = running.then(start, start);
        return next;
    };
}
