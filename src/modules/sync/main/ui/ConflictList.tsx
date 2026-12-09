import React from "react";

import { ObsidianIcon } from "ui-kit/ObsidianIcon";

import type { ConflictEntry } from "modules/sync/main/conflict-entries";

export function kindIcon({ primary }: ConflictEntry): string {
    switch (primary.kind) {
        case "changed":
            return "git-merge";
        case "local-deleted":
        case "remote-deleted":
            return "trash-2";
        case "refused":
            return "alert-triangle";
    }
}

/** What kind of conflict it is, in a few words. */
export function conflictLabel({ primary, members }: ConflictEntry): string {
    return members.length > 1
        ? `Deleted in Zotero, ${members.length} items`
        : primary.details.label;
}

/** Every conflict, by library. */
export const ConflictList: React.FC<{
    entries: ConflictEntry[];
    libraryNames: ReadonlyMap<number, string>;
    /** The open one, where the list is next to it. */
    selected?: string;
    onSelect: (id: string) => void;
}> = ({ entries, libraryNames, selected, onSelect }) => (
    <div className="zotflow-conflict-list">
        {[...new Set(entries.map((e) => e.primary.libraryID))].map(
            (libraryID) => (
                <section key={libraryID}>
                    <h3 className="zotflow-group-name zotflow-conflict-library">
                        {libraryNames.get(libraryID) ?? `Library ${libraryID}`}
                    </h3>
                    <div className="zotflow-card zotflow-conflict-items">
                        {entries
                            .filter((e) => e.primary.libraryID === libraryID)
                            .map((entry) => (
                                <button
                                    key={entry.id}
                                    type="button"
                                    className={`zotflow-conflict-item ${entry.id === selected ? "is-selected" : ""}`}
                                    aria-current={entry.id === selected}
                                    onClick={() => onSelect(entry.id)}
                                >
                                    <ObsidianIcon
                                        icon={kindIcon(entry)}
                                        className="zotflow-conflict-item-kind"
                                    />
                                    <span className="zotflow-conflict-item-text">
                                        <span>{entry.title}</span>
                                        <small>{conflictLabel(entry)}</small>
                                    </span>
                                    <ObsidianIcon
                                        icon="chevron-right"
                                        className="zotflow-conflict-item-go"
                                    />
                                </button>
                            ))}
                    </div>
                </section>
            ),
        )}
    </div>
);
