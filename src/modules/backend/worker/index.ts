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
} from "modules/backend/worker/backend";
export { backendStatus, writeRefused } from "modules/backend/worker/backend";
export {
    alternateUserID,
    authorizeLocal,
    LOCAL_API_ROOT,
    LOCAL_HEADERS,
    LocalBackend,
    localUrl,
    probeLocalZotero,
} from "modules/backend/worker/local";
export type {
    LocalBackendOptions,
    LocalFetch,
} from "modules/backend/worker/local";
export { WebBackend } from "modules/backend/worker/web";
export type { BackendLog, WebBackendOptions } from "modules/backend/worker/web";
export { errorStatus, webApiError } from "modules/backend/worker/http";
export {
    groupLibraryAccess,
    userLibraryAccess,
} from "modules/backend/worker/key-access";
export type { LibraryAccess } from "modules/backend/worker/key-access";
export { verifyWebKey, ZoteroWebApi } from "modules/backend/worker/web-api";
