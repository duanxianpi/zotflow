import { describe, expect, test } from "vitest";

import { webDavCredentials } from "modules/webdav/rules/credentials";

const ON = {
    useWebDav: true,
    webDavUrl: " https://dav.example.com/zotero/ ",
    webDavUser: " alice ",
    webdavpassword: " pass ",
};

describe("webDavCredentials", () => {
    test("the saved credentials, URL and user trimmed, password as typed", () => {
        expect(webDavCredentials(ON)).toEqual({
            url: "https://dav.example.com/zotero/",
            user: "alice",
            password: " pass ",
        });
    });

    test.each([
        ["WebDAV is off", { useWebDav: false }],
        ["no URL", { webDavUrl: "  " }],
        ["no user", { webDavUser: "" }],
        ["no password", { webdavpassword: "" }],
    ])("none when %s", (_name, patch) => {
        expect(webDavCredentials({ ...ON, ...patch })).toBeNull();
    });
});
