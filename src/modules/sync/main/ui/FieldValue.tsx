import React, { useMemo, useState } from "react";

import { foldText } from "modules/sync/main/ui/fold-text";
import { diffText } from "modules/sync/main/ui/word-diff";

import type { FieldDiff } from "modules/sync/protocol/conflicts";
import type { DiffSegment } from "modules/sync/main/ui/word-diff";

/** Fields that hold one entry per line (tags, creators, collections): diffed by line. */
const LINE_FIELDS = new Set(["tags", "creators", "collections"]);

/** A value as it is. */
export const PlainValue: React.FC<{ value: string | undefined }> = ({
    value,
}) =>
    value ? (
        <span className="zotflow-conflict-text">{value}</span>
    ) : (
        <span className="zotflow-conflict-none">Empty</span>
    );

/** Text both versions have; the middle of a long run shows with a click. */
const Unchanged: React.FC<{ text: string; first: boolean; last: boolean }> = ({
    text,
    first,
    last,
}) => {
    const [open, setOpen] = useState(false);
    const ends = open ? undefined : foldText(text, { first, last });
    if (!ends) return <>{text}</>;
    return (
        <>
            {ends.head}
            <button
                type="button"
                className="zotflow-conflict-fold"
                aria-label="Show the text between"
                onClick={() => setOpen(true)}
            >
                …
            </button>
            {ends.tail}
        </>
    );
};

/**
 * Whether an added run replaces a removed block (a rewritten value, or
 * removed lines) that does not end in a line break: shown below it, not
 * glued to its last word.
 */
function startsOwnLine(segments: DiffSegment[], i: number): boolean {
    const prev = segments[i - 1];
    if (prev?.type !== "del" || prev.text.endsWith("\n")) return false;
    return segments.length === 2 || prev.text.includes("\n");
}

/**
 * One side's value with what changed since the last sync marked: removed
 * text struck through, added text on its side's colour. Plain when there is
 * no base to compare with or the field is not diffed (HTML shown raw).
 */
export const DiffValue: React.FC<{
    field: FieldDiff;
    side: "local" | "remote";
    /** In place of a value the side does not have. */
    missing: string;
}> = ({ field, side, missing }) => {
    const value = side === "local" ? field.localValue : field.remoteValue;
    const base = field.baseValue;
    // Computed once per value, not on every choice the user makes.
    const segments = useMemo(
        () =>
            value && base !== undefined && base !== value && !field.noDiff
                ? diffText(base, value, { lines: LINE_FIELDS.has(field.field) })
                : undefined,
        [value, base, field.noDiff, field.field],
    );
    if (value === undefined)
        return <span className="zotflow-conflict-none">{missing}</span>;
    if (!segments) return <PlainValue value={value} />;
    return (
        <span className="zotflow-conflict-text">
            {segments.map((segment, i) =>
                segment.type === "same" ? (
                    <Unchanged
                        key={i}
                        text={segment.text}
                        first={i === 0}
                        last={i === segments.length - 1}
                    />
                ) : segment.type === "del" ? (
                    <del key={i}>{segment.text}</del>
                ) : (
                    <React.Fragment key={i}>
                        {startsOwnLine(segments, i) && "\n"}
                        <ins>{segment.text}</ins>
                    </React.Fragment>
                ),
            )}
        </span>
    );
};
