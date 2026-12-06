import { WebDavSettingsPage } from "modules/webdav/main/settings-page";

import type { Feature } from "app/main/context";

/** WebDAV on the main thread: its settings page. */
export const webDavFeature: Feature = {
    id: "webdav",
    register(ctx) {
        return ctx.settingsPages.register(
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
        );
    },
};

export { WEBDAV_SETTINGS } from "modules/webdav/main/settings";
export type { WebDavSettings } from "modules/webdav/main/settings";
export { webDavCredentials } from "modules/webdav/main/credentials";
