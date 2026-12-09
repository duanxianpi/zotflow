import React from "react";

import { itemTypeLabel } from "common/zotero/item-type-labels";
import { ConflictTable } from "modules/sync/main/ui/ConflictTable";
import { Count } from "modules/sync/main/ui/Count";
import {
    blockedReason,
    offersAll,
    outcomeOf,
} from "modules/sync/main/ui/conflict-outcome";
import { conflictLabel, kindIcon } from "modules/sync/main/ui/ConflictList";
import { Button, IconButton } from "ui-kit/Button";
import { ObsidianIcon } from "ui-kit/ObsidianIcon";
import { formatWhen, midSentence } from "ui-kit/time";
import { useFits } from "ui-kit/use-fits";

import type {
    ConflictAction,
    ConflictItemInfo,
} from "modules/sync/protocol/conflicts";
import type { ConflictChoice } from "modules/sync/main/conflict-selection";
import type { ConflictEntry } from "modules/sync/main/conflict-entries";

/** From this width on, a conflict is a table of four columns. */
const TABLE = 600;

const SIDES: { action: ConflictAction; side: string; name: string }[] = [
    { action: "keep-local", side: "local", name: "Keep Local" },
    { action: "accept-remote", side: "remote", name: "Accept Remote" },
];

/** What happened, in a sentence or two. */
function summaryOf({ title, primary, members }: ConflictEntry): string {
    if (members.length === 1) return primary.summary;
    // A group is described as a whole; its members' own summaries describe each item.
    const changed = members.filter((m) => m.fields.length > 0).length;
    return `“${title}” was deleted in Zotero, which deletes everything under it. ${changed} of the ${members.length} items ${changed === 1 ? "has" : "have"} changes here that were never uploaded.`;
}

/** When each side last changed the item, for screens without a table's header. */
const Times: React.FC<{ conflict: ConflictItemInfo }> = ({ conflict }) => {
    const { localModified, remoteModified } = conflict.details;
    const here = midSentence(formatWhen(localModified));
    const there = midSentence(formatWhen(remoteModified));
    if (here === "" && there === "") return null;
    const verb = conflict.kind === "local-deleted" ? "Deleted" : "Edited";
    return (
        <div className="zotflow-conflict-times">
            {here !== "" && (
                <span>
                    {verb} here {here}
                </span>
            )}
            {there !== "" && <span>Edited in Zotero {there}</span>}
        </div>
    );
};

/** One conflict: what happened, what each side holds, and the decision. */
export const ConflictDetail: React.FC<{
    entry: ConflictEntry;
    libraryName: string | undefined;
    /** Where the bar above does not show the title. */
    titled: boolean;
    choice: ConflictChoice;
    onChoose: (change: Partial<ConflictChoice>) => void;
    onResolve: () => void;
    resolving: boolean;
    /** Shows why it is a conflict. */
    onExplain: () => void;
}> = ({
    entry,
    libraryName,
    titled,
    choice,
    onChoose,
    onResolve,
    resolving,
    onExplain,
}) => {
    const [ref, fits] = useFits(TABLE);
    const wide = fits === true;
    const { primary, members, title } = entry;
    const merge = primary.kind === "changed";
    const { side } = choice;
    const outcome = outcomeOf(primary, choice);
    const unit = merge ? "field" : "item";
    const amount = (n: number) => `${n} ${n === 1 ? unit : `${unit}s`}`;

    const hint = (action: ConflictAction): string | undefined => {
        if (blockedReason(primary, action) !== undefined) return "Not possible";
        if (members.length > 1)
            return action === "keep-local"
                ? `Create all ${members.length} again in Zotero`
                : `Remove all ${members.length} here`;
        if (!merge) return primary.outcomes?.[action].hint;
        if (choice.all) return "For every field";
        const conflicts = primary.fields.filter(
            (f) => f.merge === "conflict",
        ).length;
        return conflicts === 1
            ? "For the conflict"
            : conflicts > 1
              ? `For the ${conflicts} conflicts`
              : undefined;
    };
    const blocked = SIDES.map(({ action }) =>
        blockedReason(primary, action),
    ).find((reason) => reason !== undefined);
    // What the choice does, in words; for a merge, the Result column says it.
    const effect = side ? (
        <span>
            {primary.outcomes?.[side].effect}{" "}
            {outcome?.loses !== undefined && (
                <span className="zotflow-conflict-loss">{outcome.loses}</span>
            )}
        </span>
    ) : (
        <span className="zotflow-conflict-none">
            {blocked ?? "Choose a side"}
        </span>
    );
    const overwrite = offersAll(primary) && (
        <label className="zotflow-conflict-all">
            <input
                type="checkbox"
                checked={choice.all}
                onChange={(e) => onChoose({ all: e.target.checked })}
            />
            Overwrite all fields
        </label>
    );
    const counts = outcome && (
        <span className="zotflow-conflict-counts">
            <Count
                direction="up"
                count={outcome.push}
                title={`${amount(outcome.push)} uploaded to Zotero on the next sync`}
            />
            <Count
                direction="down"
                count={outcome.pull}
                title={`${amount(outcome.pull)} changed here to match Zotero`}
            />
        </span>
    );

    return (
        <div
            ref={ref}
            className={`zotflow-scroll zotflow-conflict-detail ${wide ? "is-wide" : ""}`}
        >
            {titled && <h2 className="zotflow-conflict-title">{title}</h2>}
            <div className="zotflow-conflict-meta">
                <span>
                    {itemTypeLabel(primary.itemType)}
                    {libraryName !== undefined && ` in ${libraryName}`}
                    {primary.details.parent &&
                        `, under “${primary.details.parent.title}”`}
                </span>
                <IconButton
                    icon="help-circle"
                    label="Why is this a conflict?"
                    onClick={onExplain}
                />
            </div>
            {!wide && <Times conflict={primary} />}
            <div className="zotflow-conflict-banner">
                <ObsidianIcon icon={kindIcon(entry)} />
                <p>
                    <strong>{conflictLabel(entry)}</strong>
                    {summaryOf(entry)}
                </p>
            </div>

            <ConflictTable
                entry={entry}
                choice={choice}
                choose={(action) => onChoose({ side: action })}
                effect={effect}
                wide={wide}
            />

            <footer className="zotflow-conflict-foot">
                <div className="zotflow-conflict-foot-text">
                    {overwrite ||
                        (!wide &&
                            (side === null
                                ? (blocked ?? "Choose which side to keep")
                                : merge
                                  ? `${side === "keep-local" ? "Local" : "Zotero"} is kept`
                                  : effect))}
                    {!wide && counts}
                </div>
                <div
                    role="radiogroup"
                    aria-label="Which side to keep"
                    className="zotflow-conflict-choices"
                >
                    {SIDES.map(({ action, side: cls, name }) => (
                        <button
                            key={action}
                            type="button"
                            role="radio"
                            aria-checked={side === action}
                            className={`zotflow-conflict-choice is-${cls}`}
                            disabled={
                                blockedReason(primary, action) !== undefined
                            }
                            onClick={() => onChoose({ side: action })}
                        >
                            <span>
                                {name}
                                {wide && <small>{hint(action)}</small>}
                            </span>
                        </button>
                    ))}
                </div>
                <div className="zotflow-conflict-go">
                    {wide && counts}
                    <Button
                        main
                        disabled={
                            side === null ||
                            resolving ||
                            blockedReason(primary, side) !== undefined
                        }
                        title={outcome?.loses}
                        onClick={onResolve}
                    >
                        {resolving ? "Resolving" : "Resolve"}
                    </Button>
                </div>
            </footer>
        </div>
    );
};
