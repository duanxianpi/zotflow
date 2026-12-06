import type { WebDavCredentials } from "modules/webdav/shared/credentials";

/**
 * WebDAV in the worker's global layer. The main thread's WebDAV feature
 * pushes the saved credentials whenever the settings change; attachment
 * downloads (stage 6) read them from here, so they outlast a switch of
 * connection.
 */
export interface WebDavFacade {
    /**
     * Check credentials the user typed, before they are saved; they are used
     * for the one call and not kept. Rejects with AUTH_INVALID,
     * RESOURCE_MISSING or NETWORK_ERROR.
     */
    verify(credentials: WebDavCredentials): Promise<void>;
    /** The saved credentials, or `null` when WebDAV is off or incomplete. */
    setCredentials(credentials: WebDavCredentials | null): void;
}
