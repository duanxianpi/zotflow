/**
 * The WebDAV feature pushes the saved credentials to the worker's global
 * layer, at registration and on every change; the connection never sees
 * them.
 */
import { describe, expect, test, vi } from "vitest";

import { webDavFeature } from "modules/webdav/main";
import { WEBDAV_SETTINGS } from "modules/webdav/main/settings";
import { toDisposable } from "common/lifecycle";

import { memorySettings } from "../../settings/main/memory-settings";

import type { AppContext } from "app/main/context";

async function setup() {
    const settings = await memorySettings([WEBDAV_SETTINGS]);
    const setCredentials = vi.fn(async () => {});
    const ctx = {
        settings,
        worker: { webdav: { setCredentials, verify: vi.fn() } },
        settingsPages: {
            register: vi.fn(() => toDisposable(() => {})),
            refresh: vi.fn(),
        },
        log: { log: vi.fn() },
        notify: { notify: vi.fn() },
    } as unknown as AppContext;
    return { settings, setCredentials, ctx };
}

const SAVED = {
    useWebDav: true,
    webDavUrl: "https://dav.example.com/zotero/",
    webDavUser: "u",
    webdavpassword: "p",
};

describe("webDavFeature", () => {
    test("pushes the credentials at registration and on every change", async () => {
        const { settings, setCredentials, ctx } = await setup();

        const registered = webDavFeature.register(ctx);
        expect(setCredentials).toHaveBeenLastCalledWith(null);

        await settings.update(WEBDAV_SETTINGS, SAVED);
        expect(setCredentials).toHaveBeenLastCalledWith({
            url: "https://dav.example.com/zotero/",
            user: "u",
            password: "p",
        });

        await settings.update(WEBDAV_SETTINGS, { useWebDav: false });
        expect(setCredentials).toHaveBeenLastCalledWith(null);

        registered.dispose();
        await settings.update(WEBDAV_SETTINGS, { useWebDav: true });
        expect(setCredentials).toHaveBeenCalledTimes(3);
    });
});
