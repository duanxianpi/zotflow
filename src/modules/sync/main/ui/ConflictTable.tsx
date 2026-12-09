import React, { useState } from "react";

import { itemTypeLabel } from "common/zotero/item-type-labels";
import { fieldLabel } from "common/zotero/field-label";
import { blockedReason, sourceOf } from "modules/sync/main/ui/conflict-outcome";
import { DiffValue, PlainValue } from "modules/sync/main/ui/FieldValue";
import { ObsidianIcon } from "ui-kit/ObsidianIcon";
import { formatWhen } from "ui-kit/time";

import type {
    ConflictAction,
    ConflictItemInfo,
    FieldDiff,
} from "modules/sync/protocol/conflicts";
import type { ConflictChoice } from "modules/sync/main/conflict-selection";
import type { ConflictEntry } from "modules/sync/main/conflict-entries";

const SIDES = [
    { side: "local", action: "keep-local", name: "Local" },
    { side: "remote", action: "accept-remote", name: "Zotero" },
] as const;

const SOURCE = {
    local: { icon: "arrow-up", text: "Local" },
    remote: { icon: "arrow-down", text: "Zotero" },
    combined: { icon: "check", text: "Combined" },
};

/** Up to this many characters, a narrow screen has both sides next to each other. */
const SHORT = 48;

/** What the rows of one conflict share. */
interface RowContext {
    conflict: ConflictItemInfo;
    choice: ConflictChoice;
    choose: (side: ConflictAction) => void;
}

/** One field: what each side holds, and what is kept. */
const FieldRow: React.FC<
    RowContext & {
        field: FieldDiff;
        /** In the Result column, where the field itself has no result. */
        effect?: React.ReactNode;
        depth?: number;
    }
> = ({ conflict, choice, choose, field, effect, depth = 0 }) => {
    const merge = conflict.kind === "changed";
    const inConflict = field.merge === "conflict";
    const source = merge
        ? sourceOf(field, choice)
        : choice.side && (choice.side === "keep-local" ? "local" : "remote");
    const length = Math.max(
        field.localValue?.length ?? 0,
        field.remoteValue?.length ?? 0,
    );
    const missing = {
        local: conflict.kind === "local-deleted" ? "Deleted" : "Not available",
        remote:
            conflict.kind === "remote-deleted" ? "Deleted" : "Not available",
    };
    return (
        <div
            role="row"
            className={`zotflow-conflict-row ${length > SHORT ? "is-long" : ""} ${source === "combined" ? "has-result" : ""}`}
            style={{ "--zf-depth": depth } as React.CSSProperties}
        >
            <span role="rowheader" className="zotflow-conflict-field">
                {fieldLabel(field.field)}
                {inConflict && <small>Conflict</small>}
            </span>
            {SIDES.map(({ side, action, name }) => {
                // Clicking a value is the same as its button below: the
                // choice is for the whole conflict.
                const canChoose =
                    (!merge || inConflict || choice.all) &&
                    blockedReason(conflict, action) === undefined;
                return (
                    <span
                        key={side}
                        role="cell"
                        className={`zotflow-conflict-cell is-${side} ${
                            source === side
                                ? "is-kept"
                                : source && source !== "combined"
                                  ? "is-dropped"
                                  : ""
                        } ${canChoose ? "can-choose" : ""}`}
                        onClick={(e) => {
                            if (
                                canChoose &&
                                !(e.target as Element).closest("button") &&
                                // The user selects text.
                                !activeWindow.getSelection()?.toString()
                            )
                                choose(action);
                        }}
                    >
                        <span className="zotflow-conflict-value">
                            <span className="zotflow-conflict-side">
                                {name}
                                {source === side && (
                                    <ObsidianIcon icon="check" />
                                )}
                            </span>
                            <DiffValue
                                field={field}
                                side={side}
                                missing={missing[side]}
                            />
                        </span>
                    </span>
                );
            })}
            <span role="cell" className="zotflow-conflict-result">
                {!merge ? (
                    effect
                ) : source ? (
                    <>
                        <span
                            className={`zotflow-conflict-source is-${source}`}
                        >
                            <ObsidianIcon icon={SOURCE[source].icon} />
                            {SOURCE[source].text}
                        </span>
                        <PlainValue
                            value={
                                source === "local"
                                    ? field.localValue
                                    : source === "remote"
                                      ? field.remoteValue
                                      : field.mergedValue
                            }
                        />
                    </>
                ) : (
                    <span className="zotflow-conflict-none">Choose a side</span>
                )}
            </span>
        </div>
    );
};

/** The changes that did not conflict: folded where the screen is narrow. */
const Merged: React.FC<RowContext & { fields: FieldDiff[]; wide: boolean }> = ({
    fields,
    wide,
    ...row
}) => {
    const [opened, setOpened] = useState<boolean>();
    // Overwriting every field concerns these: show them.
    const open = opened ?? (wide || row.choice.all);
    return (
        <div className="zotflow-conflict-merged">
            <button
                type="button"
                className={open ? "is-open" : ""}
                aria-expanded={open}
                onClick={() => setOpened(!open)}
            >
                <ObsidianIcon icon="chevron-right" />
                <span>
                    {fields.length === 1
                        ? "1 other change"
                        : `${fields.length} other changes`}{" "}
                    {row.choice.all && row.choice.side ? (
                        <span className="zotflow-conflict-loss">
                            overwritten
                        </span>
                    ) : (
                        "merged for you"
                    )}
                </span>
            </button>
            {open &&
                fields.map((field) => (
                    <FieldRow key={field.field} field={field} {...row} />
                ))}
        </div>
    );
};

/** A deletion's members as the tree they form here, root first. */
function asTree(
    members: ConflictItemInfo[],
): { member: ConflictItemInfo; depth: number }[] {
    const keys = new Set(members.map((m) => m.key));
    const under = (parent: string | undefined) =>
        members.filter((m) => {
            const own = m.details.parent?.key;
            return parent === undefined
                ? own === undefined || own === m.key || !keys.has(own)
                : own === parent && own !== m.key;
        });
    const visit = (
        list: ConflictItemInfo[],
        depth: number,
    ): { member: ConflictItemInfo; depth: number }[] =>
        list.flatMap((member) => [
            { member, depth },
            ...visit(under(member.key), depth + 1),
        ]);
    return visit(under(undefined), 0);
}

/** Text in place of rows, and what the choice does next to it. */
const NoFields: React.FC<{ text: string; effect?: React.ReactNode }> = ({
    text,
    effect,
}) => (
    <div role="row" className="zotflow-conflict-no-fields">
        <span role="cell">{text}</span>
        <span role="cell" className="zotflow-conflict-result">
            {effect}
        </span>
    </div>
);

/**
 * What each side holds, field by field, and what is kept: four columns where
 * there is room (`wide`), else a card for each field.
 */
export const ConflictTable: React.FC<{
    entry: ConflictEntry;
    choice: ConflictChoice;
    choose: (side: ConflictAction) => void;
    /** What the choice does to a conflict that is not a merge. */
    effect: React.ReactNode;
    wide: boolean;
}> = ({ entry, choice, choose, effect, wide }) => {
    const { primary, members } = entry;
    const { fields, details, kind } = primary;
    const row = { conflict: primary, choice, choose };
    const merged =
        kind === "changed" ? fields.filter((f) => f.merge !== "conflict") : [];
    const rows = fields.filter((f) => !merged.includes(f));

    let body: React.ReactNode;
    if (members.length > 1) {
        const tree = asTree(members);
        const first = tree.find(({ member }) => member.fields.length > 0);
        body = tree.map(({ member, depth }) => (
            <React.Fragment key={member.key}>
                <div
                    role="row"
                    className="zotflow-conflict-member"
                    style={
                        {
                            "--zf-depth": Math.min(depth, 4),
                        } as React.CSSProperties
                    }
                >
                    <span role="cell">
                        {member.title}
                        <small>
                            {itemTypeLabel(member.itemType)}
                            {member.fields.length === 0 && ", no changes here"}
                        </small>
                    </span>
                </div>
                {member.fields.map((field, i) => (
                    <FieldRow
                        key={field.field}
                        field={field}
                        depth={Math.min(depth, 4)}
                        effect={member === first?.member && i === 0 && effect}
                        {...row}
                    />
                ))}
            </React.Fragment>
        ));
    } else if (fields.length === 0) {
        body = (
            <NoFields
                text={
                    kind === "changed"
                        ? "The two versions hold the same content."
                        : "No field changes recorded."
                }
                effect={kind !== "changed" && effect}
            />
        );
    } else {
        body = rows.map((field, i) => (
            <FieldRow
                key={field.field}
                field={field}
                effect={i === 0 && effect}
                {...row}
            />
        ));
    }

    return (
        <div
            role="table"
            aria-label="What each side holds"
            className="zotflow-conflict-table"
        >
            <div role="row" className="zotflow-conflict-head">
                <span role="columnheader">Field</span>
                <span role="columnheader" className="is-local">
                    Local (Obsidian)
                    <small>{formatWhen(details.localModified)}</small>
                </span>
                <span role="columnheader" className="is-remote">
                    Remote (Zotero)
                    <small>{formatWhen(details.remoteModified)}</small>
                </span>
                <span role="columnheader">Result</span>
            </div>
            {body}
            {merged.length > 0 && (
                <Merged fields={merged} wide={wide} {...row} />
            )}
        </div>
    );
};
