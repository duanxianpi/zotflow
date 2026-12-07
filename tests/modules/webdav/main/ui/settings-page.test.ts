/** The WebDAV settings page: there on a Web connection, not with desktop Zotero. */
import { expect, test, vi } from "vitest";

import { CONNECTION_SETTINGS } from "modules/connection/main";
import { WEBDAV_SETTINGS } from "modules/webdav/main";
import { WebDavSettingsPage } from "modules/webdav/main/ui/settings-page";

import { memorySettings } from "../../../settings/main/memory-settings";

test("shows on a Web connection only", async () => {
    const settings = await memorySettings([
        CONNECTION_SETTINGS,
        WEBDAV_SETTINGS,
    ]);
    const page = new WebDavSettingsPage(
        settings,
        { verify: vi.fn() },
        { log: vi.fn() },
        { notify: vi.fn() },
        vi.fn(),
    );
    const visible = () => (page.build().visible as () => boolean)();
    expect(visible()).toBe(true);

    await settings.update(CONNECTION_SETTINGS, { backend: "local" });
    expect(visible()).toBe(false);
});
