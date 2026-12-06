import { verifyWebDav } from "modules/webdav/worker/client";

import type { WebDavCredentials } from "modules/webdav/shared/credentials";
import type { WebDavFacade } from "modules/webdav/shared/rpc";
import type { WebDavFetch, WebDavLog } from "modules/webdav/worker/client";

export { WebDavClient } from "modules/webdav/worker/client";
export type { WebDavFetch, WebDavLog } from "modules/webdav/worker/client";

/** WebDAV in the worker's global layer: its facade and the saved credentials. */
export interface WebDavGlobal {
    readonly api: WebDavFacade;
    /** What the main thread last pushed; `null` while WebDAV is off. */
    credentials(): WebDavCredentials | null;
}

export function createWebDav(fetch: WebDavFetch, log: WebDavLog): WebDavGlobal {
    let saved: WebDavCredentials | null = null;
    return {
        api: {
            verify: (credentials) => verifyWebDav(credentials, fetch, log),
            setCredentials(credentials) {
                saved = credentials;
            },
        },
        credentials: () => saved,
    };
}
