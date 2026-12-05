import type { App, Plugin } from "obsidian";

import type { LogLevel } from "app/contracts/hosts";
import type { EventRouter } from "app/main/event-router";
import type { WorkerClient } from "app/main/worker-client";
import type { Disposable } from "shared/lifecycle";

/** Writes to the plugin's log (Activity Center, console). */
export interface Logger {
    log(
        level: LogLevel,
        message: string,
        context: string,
        details?: unknown,
    ): void;
}

export type NoticeType = "info" | "success" | "warning" | "error";

/** Shows a user-facing notice. */
export interface Notifier {
    notify(type: NoticeType, message: string): void;
}

/**
 * What a feature receives when it registers (architecture decision 4).
 * Features get their dependencies here, never from a global singleton;
 * the context grows as modules move in (settings, hosts, UI slots).
 */
export interface AppContext {
    readonly app: App;
    /**
     * For Obsidian registrations (views, commands, events). Obsidian undoes
     * those itself when the plugin unloads.
     */
    readonly plugin: Plugin;
    /** The worker's facades; connection calls carry the current generation. */
    readonly worker: WorkerClient;
    /** Worker events; a subscription ends when its Disposable is disposed. */
    readonly events: EventRouter;
    readonly log: Logger;
    readonly notify: Notifier;
}

/**
 * One main-thread feature (architecture decision 7). The composition root
 * calls `register` once, in a fixed order, and disposes what it returns in
 * the reverse order when the plugin unloads.
 */
export interface Feature {
    readonly id: string;
    register(ctx: AppContext): Disposable;
}
