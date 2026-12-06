import { CONNECTION_SETTINGS } from "connection/contracts/settings";
import { hashApiKey } from "connection/main/key-hash";
import { ConnectionManager } from "connection/main/manager";
import { ConnectionSettingsPage } from "connection/main/settings-page";
import { Disposer, toDisposable } from "shared/lifecycle";
import { SYNC_SETTINGS } from "sync/contracts/settings";
import { syncModes } from "sync/rules/modes-config";
import { WEBDAV_SETTINGS } from "webdav/contracts/settings";
import { webDavCredentials } from "webdav/rules/credentials";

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
                settings: ctx.settings,
                verifyWebKey: (apiKey) => ctx.worker.webKeys.verify(apiKey),
                connect: (config) => ctx.connector.connect(config),
                info: () => ctx.worker.connection.info(),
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

        const online = () => manager.online();
        window.addEventListener("online", online);
        disposer.add(
            toDisposable(() => window.removeEventListener("online", online)),
        );

        disposer.add(
            ctx.settingsPages.register(
                new ConnectionSettingsPage(
                    manager,
                    ctx.settings,
                    ctx.log,
                    ctx.notify,
                    () => ctx.settingsPages.refresh(),
                ),
            ),
        );
        disposer.add(manager.onChange(() => ctx.settingsPages.refresh()));

        reconcile();
        return disposer;
    },
};
