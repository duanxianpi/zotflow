import type { ConflictItemInfo } from "modules/sync/protocol/conflicts";

/**
 * One row of the conflict list: a single conflict, or every member of one
 * remote deletion (they are resolved together, so they are listed as one).
 */
export interface ConflictEntry {
    /** Stable across reloads. */
    id: string;
    title: string;
    /** The conflict the row resolves through: the group's root when it is listed. */
    primary: ConflictItemInfo;
    members: ConflictItemInfo[];
}

/**
 * The list rows for `conflicts`, one library after the other, in the order of
 * `libraries` (ids): it stays the same while conflicts are resolved.
 */
export function groupConflicts(
    conflicts: ConflictItemInfo[],
    libraries: number[],
): ConflictEntry[] {
    const out: ConflictEntry[] = [];
    const groups = new Map<string, ConflictEntry>();
    for (const c of conflicts) {
        if (!c.group || (c.groupSize ?? 1) <= 1) {
            out.push({
                id: `${c.libraryID}:${c.key}`,
                title: c.title,
                primary: c,
                members: [c],
            });
            continue;
        }
        const id = `${c.libraryID}:group:${c.group}`;
        const entry = groups.get(id);
        if (entry) {
            entry.members.push(c);
            if (c.key === c.group) {
                entry.primary = c;
                entry.title = c.title;
            }
            continue;
        }
        const created: ConflictEntry = {
            id,
            title:
                c.key === c.group
                    ? c.title
                    : (c.details.groupRoot?.title ?? c.title),
            primary: c,
            members: [c],
        };
        groups.set(id, created);
        out.push(created);
    }
    const place = ({ primary: { libraryID } }: ConflictEntry) => {
        const at = libraries.indexOf(libraryID);
        // One that is not listed: after the others, by its id.
        return at >= 0 ? at : libraries.length + libraryID;
    };
    return out.sort((a, b) => place(a) - place(b));
}

/**
 * What the user sees of a conflict and decides on, as text to compare: a
 * choice made for one state of it does not hold for another.
 */
export function shownState({ primary, members }: ConflictEntry): string {
    return JSON.stringify([
        primary.key,
        primary.kind,
        primary.group ?? "",
        members.map((m) => [
            m.key,
            m.fields,
            m.outcomes,
            m.keepLocalBlocked,
            m.acceptRemoteBlocked,
        ]),
    ]);
}
