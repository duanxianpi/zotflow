import { webDavCredentials } from "modules/webdav/main/credentials";
import { WEBDAV_SETTINGS } from "modules/webdav/main/settings";
import { WebDavSettingsPage } from "modules/webdav/main/ui/settings-page";
import { Disposer } from "common/lifecycle";

import type { WebDavCredentials } from "modules/webdav/core/credentials";
import type { Feature } from "app/main/context";

/**
 * WebDAV on the main thread: its settings page, and the saved credentials,
 * pushed to the worker now and on every change.
 */
export const webDavFeature: Feature = {
    id: "webdav",
    register(ctx) {
        const disposer = new Disposer((error) =>
            ctx.log.log("error", "Disposing failed", "WebDav", error),
        );
        const push = (credentials: WebDavCredentials | null) => {
            ctx.worker.webdav
                .setCredentials(credentials)
                .catch((error) =>
                    ctx.log.log(
                        "error",
                        "Failed to pass the WebDAV settings to the worker",
                        "WebDav",
                        error,
                    ),
                );
        };
        push(webDavCredentials(ctx.settings.get(WEBDAV_SETTINGS)));
        disposer.add(
            ctx.settings.watch(WEBDAV_SETTINGS, webDavCredentials, push),
        );
        disposer.add(
            ctx.settingsPages.register(
                new WebDavSettingsPage(
                    ctx.settings,
                    {
                        verify: (credentials) =>
                            ctx.worker.webdav.verify(credentials),
                    },
                    ctx.log,
                    ctx.notify,
                    () => ctx.settingsPages.refresh(),
                ),
            ),
        );
        return disposer;
    },
};
