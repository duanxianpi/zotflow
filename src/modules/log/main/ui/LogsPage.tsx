import React, {
    memo,
    useCallback,
    useMemo,
    useState,
    useSyncExternalStore,
} from "react";

import {
    clockTime,
    detailsText,
    entryText,
    filterLog,
    groupByDay,
} from "modules/log/main/ui/log-text";
import { Button } from "ui-kit/Button";
import { CopyButton } from "ui-kit/CopyButton";
import { Details } from "ui-kit/Details";
import { ObsidianIcon } from "ui-kit/ObsidianIcon";
import { Page, useUp } from "ui-kit/Page";

import type { LogLevel } from "app/protocol/hosts";
import type { LogEntry, LogList } from "modules/log/main/log-buffer";

const LEVEL: Record<LogLevel, { icon: string; label: string }> = {
    error: { icon: "x", label: "Error" },
    warn: { icon: "alert-triangle", label: "Warning" },
    info: { icon: "info", label: "Info" },
    debug: { icon: "terminal", label: "Debug" },
};

/** How many entries are drawn at once: a full log takes a phone most of a second. */
const STEP = 200;

/** One entry. Not drawn again for each new one. */
const Entry = memo<{
    entry: LogEntry;
    open: boolean;
    onToggle: (id: string) => void;
}>(({ entry, open, onToggle }) => {
    const { icon, label } = LEVEL[entry.level];
    const details = open ? detailsText(entry.details) : "";
    return (
        <div className={`zotflow-log-entry is-${entry.level}`}>
            <button
                type="button"
                aria-expanded={open}
                onClick={() => onToggle(entry.id)}
            >
                <span className="zotflow-log-level" aria-label={label}>
                    <ObsidianIcon icon={icon} />
                </span>
                <span className="zotflow-log-text">
                    <span className="zotflow-log-message">{entry.message}</span>
                    <small>{entry.context}</small>
                </span>
                <small>{clockTime(entry.timestamp)}</small>
            </button>
            {open && (
                <Details label="Copy this entry" copy={() => entryText(entry)}>
                    {details === "" ? (
                        "No details"
                    ) : (
                        <pre className="zotflow-log-details">{details}</pre>
                    )}
                </Details>
            )}
        </div>
    );
});

/** The Logs page: what ZotFlow wrote down since Obsidian started. */
export const LogsPage: React.FC<{ log: LogList }> = ({ log }) => {
    const entries = useSyncExternalStore(log.subscribe, log.getEntries);
    const [problems, setProblems] = useState(false);
    const [search, setSearch] = useState("");
    const [limit, setLimit] = useState(STEP);
    const [open, setOpen] = useState<string>();
    const toggle = useCallback(
        (id: string) => setOpen((was) => (was === id ? undefined : id)),
        [],
    );
    const shown = useMemo(
        () => filterLog(entries, { problems, search }),
        [entries, problems, search],
    );

    // Escape empties the search before it leaves the page.
    const endSearch = useCallback(() => setSearch(""), []);
    useUp(search === "" ? undefined : endSearch);

    return (
        <Page title="Logs">
            <div className="zotflow-log-tools">
                <input
                    type="search"
                    className="zotflow-log-search"
                    placeholder="Search"
                    aria-label="Search the logs"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                />
                <div className="zotflow-log-filter" role="group">
                    {[false, true].map((only) => (
                        <button
                            key={String(only)}
                            type="button"
                            aria-pressed={problems === only}
                            onClick={() => setProblems(only)}
                        >
                            {only ? "Problems" : "All"}
                        </button>
                    ))}
                </div>
                <div className="zotflow-log-actions">
                    <CopyButton
                        disabled={shown.length === 0}
                        text={() => shown.map(entryText).join("\n")}
                    >
                        Copy all
                    </CopyButton>
                    <Button
                        disabled={entries.length === 0}
                        onClick={() => log.clear()}
                    >
                        Clear
                    </Button>
                </div>
            </div>
            {shown.length === 0 && (
                <div className="zotflow-message">
                    {entries.length === 0
                        ? "Nothing logged yet. Logs are kept until Obsidian closes."
                        : search.trim() === ""
                          ? "No problems."
                          : "Nothing found."}
                </div>
            )}
            {groupByDay(shown.slice(0, limit)).map(({ day, entries }) => (
                <section key={day} className="zotflow-log-day">
                    <h3 className="zotflow-group-name">{day}</h3>
                    <div className="zotflow-card">
                        {entries.map((entry) => (
                            <Entry
                                key={entry.id}
                                entry={entry}
                                open={open === entry.id}
                                onToggle={toggle}
                            />
                        ))}
                    </div>
                </section>
            ))}
            {shown.length > limit && (
                <div className="zotflow-log-rest">
                    <Button onClick={() => setLimit(limit + STEP)}>
                        Show more
                    </Button>
                </div>
            )}
        </Page>
    );
};
