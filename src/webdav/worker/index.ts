import { verifyWebDav } from "webdav/worker/client";

import type { WebDavFacade } from "webdav/contracts/api";
import type { WebDavFetch, WebDavLog } from "webdav/worker/client";

export { WebDavClient } from "webdav/worker/client";
export type { WebDavFetch, WebDavLog } from "webdav/worker/client";

/** The global WebDAV facade. */
export function createWebDavFacade(
    fetch: WebDavFetch,
    log: WebDavLog,
): WebDavFacade {
    return {
        verify: (credentials) => verifyWebDav(credentials, fetch, log),
    };
}
