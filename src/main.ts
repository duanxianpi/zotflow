import { Plugin } from "obsidian";
import workerCode from "virtual:worker";

import { startAppMain } from "app/main";
import { LogBuffer } from "app/main/log-buffer";
import { ObsidianNotifier } from "app/main/notifier";
import { spawnWorker } from "app/main/worker-thread";
import { Disposer } from "shared/lifecycle";

const CONTEXT = "Plugin";

/**
 * The plugin entry: lifecycle only. Build the sinks, start the worker, hand
 * both to the composition root; on unload, dispose in reverse.
 */
export default class ZotFlowPlugin extends Plugin {
    private running: Disposer | undefined;

    override async onload(): Promise<void> {
        const log = new LogBuffer();
        const notify = new ObsidianNotifier();
        const disposer = new Disposer((error) =>
            log.log("error", "Unloading failed", CONTEXT, error),
        );
        this.running = disposer;
        try {
            const thread = disposer.add(spawnWorker(workerCode));
            disposer.add(
                await startAppMain({
                    plugin: this,
                    worker: thread.remote,
                    log,
                    notify,
                }),
            );
        } catch (error) {
            log.log("error", "ZotFlow failed to start", CONTEXT, error);
            notify.notify("error", "ZotFlow failed to start.");
            disposer.dispose();
        }
    }

    override onunload(): void {
        this.running?.dispose();
        this.running = undefined;
    }
}
