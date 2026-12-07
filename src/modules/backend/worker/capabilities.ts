/**
 * What a backend is and can do, for both threads: the main thread shows a
 * capability's absence instead of failing silently (goal Z5).
 */

/** Where the library comes from: the Zotero Web API or desktop Zotero. */
export type BackendKind = "web" | "local";

/** What one backend supports. */
export interface BackendCapabilities {
    /** Local changes can be uploaded. */
    write: boolean;
    /** Attachment files can be downloaded. */
    files: boolean;
    /** Group libraries are available. */
    groups: boolean;
    /** It tells what the account may do in each group; else only a write shows it. */
    groupAccess: boolean;
}
