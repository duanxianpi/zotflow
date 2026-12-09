import { Plugin, requestUrl } from "obsidian";
import workerCode from "virtual:worker";

import { ActivityHost } from "modules/activity/main";
import { LogBuffer, logsPage } from "modules/log/main";
import { startAppMain } from "app/main";
import { ObsidianNotifier } from "app/main/notifier";
import { SETTINGS_SLICES } from "app/main/slices";
import { spawnWorker } from "app/main/worker-thread";
import {
    obsidianBackends,
    SettingsPages,
    SettingsStore,
    ZotFlowSettingTab,
} from "modules/settings/main";
import { Disposer } from "common/lifecycle";
import { addZotFlowIcon } from "ui-kit/logo";

const CONTEXT = "Plugin";

/**
 * The plugin entry: lifecycle only. Build the sinks, open the settings,
 * start the worker, hand them to the composition root; on unload, dispose
 * in reverse.
 */
export default class ZotFlowPlugin extends Plugin {
    private running: Disposer | undefined;
    private settingsStore: SettingsStore | undefined;
    private readonly log = new LogBuffer();

    override async onload(): Promise<void> {
        const log = this.log;
        const notify = new ObsidianNotifier();
        const disposer = new Disposer((error) =>
            log.log("error", "Unloading failed", CONTEXT, error),
        );
        this.running = disposer;
        addZotFlowIcon();
        try {
            const settings = await SettingsStore.open({
                backends: obsidianBackends(this),
                slices: SETTINGS_SLICES,
                log,
                notify,
            });
            this.settingsStore = settings;
            disposer.add(() => {
                this.settingsStore = undefined;
            });
            const settingsPages = new SettingsPages();
            const tab = disposer.add(
                new ZotFlowSettingTab(this.app, this, settingsPages, settings),
            );
            this.addSettingTab(tab);

            const activity = disposer.add(new ActivityHost(this.app));
            disposer.add(activity.register(logsPage(log)));

            const thread = disposer.add(spawnWorker(workerCode));
            disposer.add(
                await startAppMain({
                    plugin: this,
                    worker: thread.remote,
                    workerFailed: thread.failed,
                    requestUrl,
                    log,
                    notify,
                    settings,
                    settingsPages,
                    activity,
                }),
            );
        } catch (error) {
            log.log("error", "ZotFlow failed to start", CONTEXT, error);
            notify.notify("error", "ZotFlow failed to start.");
            disposer.dispose();
        }
    }

    /** data.json changed on disk (Obsidian Sync or another tool). */
    override async onExternalSettingsChange(): Promise<void> {
        try {
            await this.settingsStore?.reload();
        } catch (error) {
            this.log.log(
                "error",
                "Reading the changed settings failed",
                CONTEXT,
                error,
            );
        }
    }

    override onunload(): void {
        this.running?.dispose();
        this.running = undefined;
    }
}
