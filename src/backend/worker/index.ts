/**
 * The backend module's worker side: one interface over the Zotero servers
 * the sync engine reads and writes, and its implementations.
 */
export type {
    AccountFacts,
    Backend,
    Deletions,
    Fetched,
    LibraryRef,
    VersionListing,
    WriteResponse,
} from "backend/worker/backend";
export { backendStatus } from "backend/worker/backend";
export {
    alternateUserID,
    authorizeLocal,
    LOCAL_API_ROOT,
    LOCAL_HEADERS,
    LocalBackend,
    localUrl,
    probeLocalZotero,
} from "backend/worker/local";
export type { LocalBackendOptions, LocalFetch } from "backend/worker/local";
export { WebBackend } from "backend/worker/web";
export type { BackendLog, WebBackendOptions } from "backend/worker/web";
