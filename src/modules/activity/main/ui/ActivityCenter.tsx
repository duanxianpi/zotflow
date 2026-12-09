import React, {
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useSyncExternalStore,
} from "react";

import { ObsidianIcon } from "ui-kit/ObsidianIcon";
import { Bar, PageFrameProvider } from "ui-kit/Page";
import { useFits } from "ui-kit/use-fits";

import type {
    ActivityPage,
    ActivityPages,
    OpenPage,
    PageStatus,
} from "modules/activity/main/pages";

/** From this size on, the list of pages is a sidebar next to the page. */
const SIDEBAR = { width: 700, height: 480 };

const NO_STATUS = (): PageStatus => ({});

/** One page in the list of pages. */
const NavRow: React.FC<{
    page: ActivityPage;
    /** Where the list is a sidebar. */
    sidebar: boolean;
    selected: boolean;
    onOpen: () => void;
}> = ({ page, sidebar, selected, onOpen }) => {
    // The same for as long as the row is there: rows are keyed by page.
    const useStatus = page.useStatus ?? NO_STATUS;
    const { waiting = 0, note, short } = useStatus();
    const text = sidebar ? short : note;
    return (
        <button
            type="button"
            className={`zotflow-ac-page ${selected ? "is-selected" : ""}`}
            aria-current={selected ? "page" : undefined}
            onClick={onOpen}
        >
            <ObsidianIcon icon={page.icon} />
            <span className="zotflow-ac-page-name">{page.label}</span>
            {waiting > 0 ? (
                <span className="zotflow-badge">{waiting}</span>
            ) : (
                text !== undefined && (
                    <span className="zotflow-ac-page-note">{text}</span>
                )
            )}
            {!sidebar && (
                <ObsidianIcon
                    icon="chevron-right"
                    className="zotflow-ac-page-go"
                />
            )}
        </button>
    );
};

/**
 * The Activity Center. Where there is room, the list of pages is a sidebar
 * next to the open page; where there is not, it is the first screen, and a
 * page covers it.
 */
export const ActivityCenter: React.FC<{
    pages: ActivityPages;
    openPage: OpenPage;
    /** Gets the function that goes one level up, or says it is at the top. */
    goUp: { current: () => boolean };
    close: () => void;
}> = ({ pages, openPage, goUp, close }) => {
    const list = useSyncExternalStore(
        (listener) => pages.subscribe(listener),
        () => pages.list(),
    );
    const selected = useSyncExternalStore(openPage.subscribe, openPage.get);
    const [ref, sidebar] = useFits(SIDEBAR.width, SIDEBAR.height);

    const shown =
        list.find((page) => page.id === selected) ??
        (sidebar ? list[0] : undefined);

    useEffect(() => {
        const ends = list.map((page) => page.whileOpen?.());
        return () => ends.forEach((end) => end?.());
    }, [list]);

    // The page's own way up, while it is below its start.
    const pageUp = useRef<() => void>();
    useLayoutEffect(() => {
        goUp.current = () => {
            if (pageUp.current) pageUp.current();
            else if (!sidebar && shown) openPage.set(undefined);
            else return false;
            return true;
        };
        return () => {
            goUp.current = () => false;
        };
    }, [goUp, openPage, sidebar, shown]);

    const frame = useMemo(
        () => ({
            close,
            ...(sidebar ? {} : { back: () => openPage.set(undefined) }),
            setUp: (up: (() => void) | undefined) => {
                pageUp.current = up;
            },
        }),
        [close, openPage, sidebar],
    );

    const glances = (place: "home" | "sidebar") =>
        list.map(
            ({ id, Glance }) => Glance && <Glance key={id} place={place} />,
        );
    const nav = (
        <nav className="zotflow-ac-pages" aria-label="Pages">
            {list.map((page) => (
                <NavRow
                    key={page.id}
                    page={page}
                    sidebar={sidebar === true}
                    selected={page === shown}
                    onOpen={() => {
                        // The open page again: back to its start.
                        if (page === shown) pageUp.current?.();
                        openPage.set(page.id);
                    }}
                />
            ))}
        </nav>
    );

    return (
        <div
            ref={ref}
            className={`zotflow-surface ${sidebar ? "has-sidebar" : ""}`}
        >
            {sidebar && (
                <aside className="zotflow-ac-sidebar">
                    <h1>Activity Center</h1>
                    {nav}
                    {glances("sidebar")}
                </aside>
            )}
            {sidebar === undefined ? null : shown ? (
                // The same element at every size: a page that is open stays
                // as it is when the window is resized.
                <PageFrameProvider key="page" value={frame}>
                    <main
                        key={shown.id}
                        className={`zotflow-pane ${sidebar ? "" : "is-in"}`}
                    >
                        <shown.Component open={openPage.set} />
                    </main>
                </PageFrameProvider>
            ) : (
                <main key="home" className="zotflow-pane">
                    <Bar title="Activity Center" centered close={close} />
                    <div className="zotflow-scroll">
                        {glances("home")}
                        {nav}
                    </div>
                </main>
            )}
        </div>
    );
};
