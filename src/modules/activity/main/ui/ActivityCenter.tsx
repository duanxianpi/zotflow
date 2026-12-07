import React, { useEffect, useState, useSyncExternalStore } from "react";

import { ObsidianIcon } from "ui-kit/ObsidianIcon";

import type { ActivityPage, ActivityPages } from "modules/activity/main/pages";

/** The tab of one page; runs the page's badge hook, if any. */
const Tab: React.FC<{
    page: ActivityPage;
    active: boolean;
    onSelect: () => void;
}> = ({ page, active, onSelect }) => (
    <div
        className={`zotflow-ac-tab ${active ? "is-active" : ""}`}
        onClick={onSelect}
    >
        <span className="nav-icon">
            <ObsidianIcon icon={page.icon} />
        </span>
        <span className="zotflow-ac-tab-label">{page.label}</span>
        {page.useBadge && <Badge useBadge={page.useBadge} />}
    </div>
);

const Badge: React.FC<{ useBadge: () => number }> = ({ useBadge }) => {
    const count = useBadge();
    return count > 0 ? (
        <span className="zotflow-ac-tab-badge">{count}</span>
    ) : null;
};

/**
 * The Activity Center: a tab per registered page, the selected page below.
 * `requested` is the page asked for when it opened, or since: a change
 * selects it.
 */
export const ActivityCenter: React.FC<{
    pages: ActivityPages;
    requested?: { pageId: string | undefined };
}> = ({ pages, requested }) => {
    const list = useSyncExternalStore(
        (listener) => pages.subscribe(listener),
        () => pages.list(),
    );
    const [selected, setSelected] = useState<string | undefined>(
        requested?.pageId,
    );
    useEffect(() => {
        if (requested?.pageId !== undefined) setSelected(requested.pageId);
    }, [requested]);

    const current = list.find((p) => p.id === selected) ?? list[0];
    if (current === undefined) {
        return <div className="zotflow-ac-content">Nothing to show yet.</div>;
    }
    const Page = current.Component;
    return (
        <>
            <div className="zotflow-ac-tabs">
                {list.map((page) => (
                    <Tab
                        key={page.id}
                        page={page}
                        active={page.id === current.id}
                        onSelect={() => setSelected(page.id)}
                    />
                ))}
            </div>
            <div className="zotflow-ac-content">
                <Page key={current.id} open={setSelected} />
            </div>
        </>
    );
};
