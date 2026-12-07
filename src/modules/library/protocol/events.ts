/** The library module's events (`AppEvents`). */
export interface LibraryEvents {
    /**
     * The account's libraries, what it may do in them, or how they sync may
     * have changed: Zotero was asked who the account is (every sync does),
     * or the user changed a sync mode. Raised once the worker uses it.
     */
    "library.changed": { cause: "account" | "modes" };
}
