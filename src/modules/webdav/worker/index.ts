import { verifyWebDav } from "modules/webdav/worker/client";

import type { WebDavFacade } from "modules/webdav/contracts/api";
import type { WebDavFetch, WebDavLog } from "modules/webdav/worker/client";

export { WebDavClient } from "modules/webdav/worker/client";
export type { WebDavFetch, WebDavLog } from "modules/webdav/worker/client";

/** The global WebDAV facade. */
export function createWebDavFacade(
    fetch: WebDavFetch,
    log: WebDavLog,
): WebDavFacade {
    return {
        verify: (credentials) => verifyWebDav(credentials, fetch, log),
    };
}
