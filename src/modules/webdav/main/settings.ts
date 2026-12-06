import { defineSlice } from "modules/settings/shared/slice";

/**
 * WebDAV for attachment files. Key names are 1.x's, so they carry over;
 * the server and user sync with the vault, the password stays on each
 * device.
 */
export interface WebDavSettings {
    useWebDav: boolean;
    webDavUrl: string;
    webDavUser: string;
    webdavpassword: string;
}

export const WEBDAV_SETTINGS = defineSlice<WebDavSettings>("webdav", {
    useWebDav: { area: "shared", default: false },
    webDavUrl: { area: "shared", default: "" },
    webDavUser: { area: "shared", default: "" },
    webdavpassword: { area: "secret", default: "" },
});
