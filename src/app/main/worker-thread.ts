import * as Comlink from "comlink";

import type { AppWorkerEntry } from "app/contracts/worker-api";
import type { Disposable } from "shared/lifecycle";

/** The running worker and the Comlink proxy to its entry. */
export interface WorkerThread extends Disposable {
    readonly remote: Comlink.Remote<AppWorkerEntry>;
}

/**
 * Start the worker from its bundled source. The plugin ships as one file,
 * so the worker runs from a Blob URL; the URL lives as long as the worker,
 * since the script may still be loading after `new Worker` returns.
 *
 * Disposing terminates the worker at once: whatever its layers still had
 * to do is cut short, which is why the composition root asks it to stop
 * first.
 */
export function spawnWorker(code: string): WorkerThread {
    const url = URL.createObjectURL(
        new Blob([code], { type: "application/javascript" }),
    );
    const worker = new Worker(url);
    const remote = Comlink.wrap<AppWorkerEntry>(worker);
    let disposed = false;
    return {
        remote,
        dispose() {
            if (disposed) return;
            disposed = true;
            remote[Comlink.releaseProxy]();
            worker.terminate();
            URL.revokeObjectURL(url);
        },
    };
}
