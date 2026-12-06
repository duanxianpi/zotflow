import type { WebDavCredentials } from "modules/webdav/contracts/credentials";

/**
 * WebDAV in the worker's global layer: checks credentials the user typed,
 * before they are saved. They are used for the one call and not kept.
 */
export interface WebDavFacade {
    /** Rejects with AUTH_INVALID, RESOURCE_MISSING or NETWORK_ERROR. */
    verify(credentials: WebDavCredentials): Promise<void>;
}
