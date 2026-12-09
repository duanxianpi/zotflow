import type {
    ConflictAction,
    ConflictItemInfo,
    ConflictResolution,
    FieldDiff,
    ResolutionOutcome,
} from "modules/sync/protocol/conflicts";
import type { ConflictChoice } from "modules/sync/main/conflict-selection";

/** Where a resolution takes a field from. */
export type FieldSource = "local" | "remote" | "combined";

const fields = (n: number) => `${n} ${n === 1 ? "field" : "fields"}`;

/** The resolution a choice stands for; null while no side is chosen. */
export function resolutionOf({
    side,
    all,
}: ConflictChoice): ConflictResolution | null {
    return side && (all ? `${side}-copy` : side);
}

/**
 * Whether one side's copy can be taken whole: when conflicting fields and
 * merged ones are both present, so "only the conflicts" and "every field"
 * mean different things to the user (even where a result happens to match).
 */
export function offersAll({ kind, fields }: ConflictItemInfo): boolean {
    return (
        kind === "changed" &&
        fields.some((f) => f.merge === "conflict") &&
        fields.some((f) => f.merge !== "conflict")
    );
}

/**
 * Where the choice takes a field from, for an item changed on both sides: a
 * conflicting field from the chosen side, any other field from wherever its
 * change came. Null for a conflicting field while no side is chosen.
 */
export function sourceOf(
    { merge }: FieldDiff,
    { side, all }: ConflictChoice,
): FieldSource | null {
    if (merge && merge !== "conflict" && !(all && side)) return merge;
    return side && (side === "keep-local" ? "local" : "remote");
}

/** What the chosen resolution does; undefined while no side is chosen. */
export function outcomeOf(
    conflict: ConflictItemInfo,
    choice: ConflictChoice,
): Pick<ResolutionOutcome, "push" | "pull" | "loses"> | undefined {
    if (!choice.side) return undefined;
    return conflict.kind === "changed"
        ? mergeOutcome(conflict.fields, choice)
        : conflict.outcomes?.[choice.side];
}

function mergeOutcome(
    diffs: FieldDiff[],
    choice: ConflictChoice,
): Pick<ResolutionOutcome, "push" | "pull" | "loses"> {
    let push = 0;
    let pull = 0;
    // Fields where a side's own value is not kept.
    let lostHere = 0;
    let lostThere = 0;
    for (const f of diffs) {
        const source = sourceOf(f, choice);
        if (source !== "remote") push++;
        if (source !== "local") pull++;
        if (source === "remote" && f.merge !== "remote") lostHere++;
        if (source === "local" && f.merge !== "local") lostThere++;
    }
    const losses: string[] = [];
    if (lostHere > 0)
        losses.push(`Your changes to ${fields(lostHere)} here are discarded.`);
    if (lostThere > 0)
        losses.push(
            `Zotero's changes to ${fields(lostThere)} are overwritten.`,
        );
    return {
        push,
        pull,
        ...(losses.length > 0 ? { loses: losses.join(" ") } : {}),
    };
}

/** Why a side cannot be chosen, if it cannot. */
export function blockedReason(
    conflict: ConflictItemInfo,
    side: ConflictAction,
): string | undefined {
    return side === "keep-local"
        ? conflict.keepLocalBlocked
        : conflict.acceptRemoteBlocked;
}
