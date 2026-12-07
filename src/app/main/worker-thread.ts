import * as Comlink from "comlink";

import type { AppWorkerEntry } from "app/protocol/rpc";
import type { Disposable } from "common/lifecycle";

/** The running worker and the Comlink proxy to its entry. */
export interface WorkerThread extends Disposable {
    readonly remote: Comlink.Remote<AppWorkerEntry>;
    /**
     * Rejects at the worker's first error nothing caught: a script that
     * could not load or threw while loading answers no call.
     */
    readonly failed: Promise<never>;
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
    const failed = new Promise<never>((_resolve, reject) => {
        worker.addEventListener("error", (event) =>
            reject(
                new Error(`The worker failed: ${event.message || "no reason"}`),
            ),
        );
        worker.addEventListener("messageerror", () =>
            reject(new Error("A message from the worker could not be read")),
        );
    });
    // Only its start waits for this.
    failed.catch(() => {});
    const remote = Comlink.wrap<AppWorkerEntry>(worker);
    let disposed = false;
    return {
        remote,
        failed,
        dispose() {
            if (disposed) return;
            disposed = true;
            remote[Comlink.releaseProxy]();
            worker.terminate();
            URL.revokeObjectURL(url);
        },
    };
}
