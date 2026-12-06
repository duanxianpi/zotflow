import type { LibrarySyncMode } from "modules/sync/contracts/sync";

/**
 * The sync modes a library allows and the one it starts with: none but
 * `ignored` without read access, no `bidirectional` without write access.
 */
export function libraryModes(
    canRead: boolean,
    canWrite: boolean,
): { defaultMode: LibrarySyncMode; allowed: LibrarySyncMode[] } {
    if (!canRead) return { defaultMode: "ignored", allowed: ["ignored"] };
    if (!canWrite) {
        return { defaultMode: "readonly", allowed: ["readonly", "ignored"] };
    }
    return {
        defaultMode: "bidirectional",
        allowed: ["bidirectional", "readonly", "ignored"],
    };
}
