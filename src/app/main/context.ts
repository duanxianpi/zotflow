import type { App, Plugin } from "obsidian";

import type { ActivitySlots } from "modules/activity/main";
import type { ConnectOutcome } from "app/contracts/connection";
import type { LogLevel } from "app/contracts/hosts";
import type { EventRouter } from "app/main/event-router";
import type { WorkerClient } from "app/main/worker-client";
import type { ConnectionConfig } from "modules/connection/contracts/config";
import type { Settings, SettingsPageSlots } from "modules/settings/main";
import type { Disposable } from "common/lifecycle";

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

/** Writes an editor's waiting edits now; resolves once the worker has them. */
export type EditFlusher = () => Promise<void>;

/**
 * Edits open editors hold back while the user types, written on demand
 * (before a sync). An editor registers its flusher while it is open.
 */
export interface PendingEdits {
    /** Registers `flush`; returns the unregister function. */
    register(flush: EditFlusher): () => void;
    /** Writes every waiting edit. Never rejects: a failed write is logged. */
    flushAll(): Promise<void>;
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
    /** Add pages to the Activity Center, and open it. */
    readonly activity: ActivitySlots;
    /** Edits open editors hold back; written before a sync. */
    readonly pendingEdits: PendingEdits;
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
