import { CONNECTION_SETTINGS } from "connection/contracts/settings";
import { hashApiKey } from "connection/main/key-hash";
import { ConnectionManager } from "connection/main/manager";
import { ConnectionSettingsPage } from "connection/main/settings-page";
import { Disposer, toDisposable } from "shared/lifecycle";
import { SYNC_SETTINGS } from "sync/contracts/settings";
import { syncModes } from "sync/rules/modes-config";
import { WEBDAV_SETTINGS } from "webdav/contracts/settings";
import { webDavCredentials } from "webdav/rules/credentials";

import { Platform } from "obsidian";

import type { App } from "obsidian";
import type { Feature } from "app/main/context";

/** Obsidian's id of the open vault; not in its typings. */
function vaultId(app: App): string {
    const appId: unknown = (app as unknown as { appId?: unknown }).appId;
    if (typeof appId !== "string" || appId === "") {
        throw new Error("Obsidian did not report this vault's id");
    }
    return appId;
}

/**
 * The Zotero connection on the main thread: keeps the worker's connection
 * in step with the settings and adds the Zotero settings page.
 */
export const connectionFeature: Feature = {
    id: "connection",
    register(ctx) {
        const disposer = new Disposer((error) =>
            ctx.log.log("error", "Disposing failed", "Connection", error),
        );
        const manager = disposer.add(
            new ConnectionManager({
                appId: vaultId(ctx.app),
                appName: `ZotFlow (${ctx.app.vault.getName()})`,
                settings: ctx.settings,
                verifyWebKey: (apiKey) => ctx.worker.webKeys.verify(apiKey),
                probeLocal: () => ctx.worker.localZotero.probe(),
                authorizeLocal: (serverID, appName) =>
                    ctx.worker.localZotero.authorize(serverID, appName),
                connect: (config) => ctx.connector.connect(config),
                info: () => ctx.worker.connection.info(),
                pendingWork: () => ctx.worker.sync.pendingWork(),
                hashKey: hashApiKey,
                log: ctx.log,
                notify: ctx.notify,
            }),
        );
        const reconcile = () => void manager.schedule();
        disposer.add(
            ctx.settings.watch(
                CONNECTION_SETTINGS,
                (values) => [
                    values.backend,
                    values.zoteroapikey,
                    values.webAccount,
                    values.zoterolocalkey,
                    values.localAccount,
                    values.legacyDbUserID,
                ],
                reconcile,
            ),
        );
        disposer.add(
            ctx.settings.watch(WEBDAV_SETTINGS, webDavCredentials, reconcile),
        );
        disposer.add(
            ctx.settings.watch(
                SYNC_SETTINGS,
                (values) => syncModes(values.librariesConfig),
                reconcile,
            ),
        );

        disposer.add(
            ctx.events.on(
                "connection.writeRefused",
                () => void manager.writeRefused(),
            ),
        );

        const online = () => manager.online();
        window.addEventListener("online", online);
        disposer.add(
            toDisposable(() => window.removeEventListener("online", online)),
        );

        disposer.add(
            ctx.settingsPages.register(
                new ConnectionSettingsPage({
                    manager,
                    settings: ctx.settings,
                    log: ctx.log,
                    notify: ctx.notify,
                    redraw: () => ctx.settingsPages.refresh(),
                    // Desktop Zotero's Local API exists only on a computer.
                    desktop: Platform.isDesktopApp,
                }),
            ),
        );
        disposer.add(manager.onChange(() => ctx.settingsPages.refresh()));

        reconcile();
        return disposer;
    },
};
