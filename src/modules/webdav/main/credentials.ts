import type { WebDavCredentials } from "modules/webdav/shared/credentials";
import type { WebDavSettings } from "modules/webdav/main/settings";

/**
 * The credentials the settings hold, or `null` when WebDAV is off or any
 * part is missing: then attachment files come from Zotero storage.
 */
export function webDavCredentials(
    settings: Readonly<WebDavSettings>,
): WebDavCredentials | null {
    const url = settings.webDavUrl.trim();
    const user = settings.webDavUser.trim();
    const password = settings.webdavpassword;
    if (!settings.useWebDav || url === "" || user === "" || password === "") {
        return null;
    }
    return { url, user, password };
}
