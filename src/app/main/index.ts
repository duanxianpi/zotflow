import * as Comlink from "comlink";

import { EventRouter } from "app/main/event-router";
import { FEATURES } from "app/main/features";
import { GenerationTracker } from "app/main/generation";
import { PendingEdits } from "app/main/pending-edits";
import { createNetHost } from "app/main/net-host";
import { createWorkerClient } from "app/main/worker-client";
import { Disposer } from "common/lifecycle";
import { installErrorTransfer } from "app/protocol/error-transfer";
import { waitAtMost } from "common/timers";

import type { Plugin } from "obsidian";
import type { ActivitySlots } from "modules/activity/main";
import type { HostApi } from "app/protocol/hosts";
import type { AppWorkerEntry, WorkerApi } from "app/protocol/rpc";
import type {
    AppContext,
    Connector,
    Feature,
    Logger,
    Notifier,
} from "app/main/context";
import type { RequestUrl } from "app/main/net-host";
import type { Settings, SettingsPageSlots } from "modules/settings/main";
import type { Disposable } from "common/lifecycle";

const CONTEXT = "AppMain";

/** How long the worker may take to start: it loads its script and no data. */
const START_TIMEOUT_MS = 30_000;

/**
 * What `main.ts` hands the composition root: the plugin, the worker's
 * entry, Obsidian's `requestUrl`, the log and notice sinks, the opened
 * settings, and the page slots of the settings tab and the Activity Center.
 */
export interface AppMainDeps {
    plugin: Plugin;
    worker: Comlink.Remote<AppWorkerEntry>;
    /** Rejects when the worker cannot run (`WorkerThread.failed`). */
    workerFailed: Promise<never>;
    requestUrl: RequestUrl;
    log: Logger;
    notify: Notifier;
    settings: Settings;
    settingsPages: SettingsPageSlots;
    activity: ActivitySlots;
    /** Defaults to `FEATURES`; tests pass their own. */
    features?: readonly Feature[];
    /** Defaults to `CONNECTION_FACADES`; tests pass their own. */
    connectionFacades?: readonly string[];
}

/**
 * The main thread's composition root (architecture decision 7): start the
 * worker's runtime, build the context, register every feature in order.
 * Disposing the result disposes the features in reverse, closes the event
 * router and stops the worker's runtime.
 *
 * Rejects if the worker fails or does not start in time.
 *
 * A feature whose `register` throws is logged and skipped; the others
 * still register.
 */
export async function startAppMain(deps: AppMainDeps): Promise<Disposable> {
    installErrorTransfer();
    const { log } = deps;
    const disposer = new Disposer((error) =>
        log.log("error", "Disposing a feature failed", CONTEXT, error),
    );

    const generation = new GenerationTracker(0);
    const events = new EventRouter(generation, (name, error) =>
        log.log("error", `Handler of ${name} failed`, CONTEXT, error),
    );
    disposer.add(() => events.close());

    const host: HostApi = {
        log: {
            async write(level, message, context, details) {
                log.log(level, message, context, details);
            },
        },
        events: {
            async dispatch(envelope) {
                events.dispatch(envelope);
            },
        },
        net: createNetHost(deps.requestUrl),
    };
    const { gen } = await waitAtMost(
        Promise.race([
            deps.worker.start(Comlink.proxy(host)),
            deps.workerFailed,
        ]),
        { ms: START_TIMEOUT_MS },
    );
    generation.adopt(gen);
    disposer.add(() => {
        deps.worker.stop().catch((error: unknown) => {
            log.log(
                "warn",
                "Stopping the worker runtime failed",
                CONTEXT,
                error,
            );
        });
    });

    const connector: Connector = {
        async connect(config) {
            const outcome = await deps.worker.connect(config);
            generation.adopt(outcome.gen);
            return outcome;
        },
    };

    const ctx: AppContext = {
        app: deps.plugin.app,
        plugin: deps.plugin,
        // Comlink types a data property as a promise of its value, but the
        // remote proxy also walks into it: `api.x.y()` is one path call,
        // resolved on the worker at call time.
        worker: createWorkerClient(
            deps.worker.api as unknown as Comlink.Remote<WorkerApi>,
            generation,
            deps.connectionFacades,
        ),
        events,
        connector,
        log,
        notify: deps.notify,
        settings: deps.settings,
        settingsPages: deps.settingsPages,
        activity: deps.activity,
        pendingEdits: new PendingEdits(log),
    };

    for (const feature of deps.features ?? FEATURES) {
        try {
            disposer.add(feature.register(ctx));
        } catch (error) {
            log.log(
                "error",
                `Feature ${feature.id} failed to register`,
                CONTEXT,
                error,
            );
        }
    }
    return disposer;
}
