import type { App, Plugin } from "obsidian";

import type { ConnectOutcome } from "app/contracts/connection";
import type { LogLevel } from "app/contracts/hosts";
import type { EventRouter } from "app/main/event-router";
import type { WorkerClient } from "app/main/worker-client";
import type { ConnectionConfig } from "connection/contracts/config";
import type { Settings, SettingsPageSlots } from "settings/main";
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

/** A link shown after a notice's message, opened in a new tab. */
export interface NoticeLink {
    text: string;
    href: string;
}

/** Shows a user-facing notice. */
export interface Notifier {
    /** A notice with a link stays until dismissed, so it can be clicked. */
    notify(type: NoticeType, message: string, link?: NoticeLink): void;
}

/**
 * Opens and closes the worker's Zotero connection. Only the connection
 * feature uses it; everyone else follows `app.connectionChanged`.
 */
export interface Connector {
    /** See `AppWorkerEntry.connect`; the outcome's generation is adopted. */
    connect(config: ConnectionConfig | null): Promise<ConnectOutcome>;
}

/**
 * What a feature receives when it registers (architecture decision 4).
 * Features get their dependencies here, never from a global singleton;
 * the context grows as modules move in (hosts, more UI slots).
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
    readonly connector: Connector;
    readonly log: Logger;
    readonly notify: Notifier;
    /** Read, write and watch settings slices. */
    readonly settings: Settings;
    /** Add pages to ZotFlow's settings tab. */
    readonly settingsPages: SettingsPageSlots;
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
