/** How one library takes part in sync (1.x `librariesConfig[id].mode`). */
export type LibrarySyncMode = "bidirectional" | "readonly" | "ignored";

/**
 * The sync modes a library allows and the one it starts with: none but
 * `ignored` without read access, no `bidirectional` without write access.
 * Where the write access is not known (`accessKnown`), the user may choose
 * `bidirectional`, but it starts `readonly` (decision of 2026-12-07).
 */
export function libraryModes(
    canRead: boolean,
    canWrite: boolean,
    accessKnown = true,
): { defaultMode: LibrarySyncMode; allowed: LibrarySyncMode[] } {
    if (!canRead) return { defaultMode: "ignored", allowed: ["ignored"] };
    if (!canWrite) {
        return { defaultMode: "readonly", allowed: ["readonly", "ignored"] };
    }
    return {
        defaultMode: accessKnown ? "bidirectional" : "readonly",
        allowed: ["bidirectional", "readonly", "ignored"],
    };
}

/**
 * The mode a library syncs with: the one `stored` in the settings, or the
 * default when none is or the account's access no longer allows it. The one
 * rule the engine and every page follow; the settings keep what the user
 * chose, so it holds again once the access is back.
 */
export function effectiveMode(
    stored: LibrarySyncMode | undefined,
    { defaultMode, allowed }: ReturnType<typeof libraryModes>,
): LibrarySyncMode {
    return stored !== undefined && allowed.includes(stored)
        ? stored
        : defaultMode;
}
