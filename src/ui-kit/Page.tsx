import React, { createContext, useContext, useLayoutEffect } from "react";

import { IconButton } from "ui-kit/Button";
import { ObsidianIcon } from "ui-kit/ObsidianIcon";

/** What surrounds a page: how it is left. */
export interface PageFrame {
    close: () => void;
    /** Back to what led to the page; not set where that is still in sight. */
    back?: () => void;
    /** See `useUp`. */
    setUp: (up: (() => void) | undefined) => void;
}

const Frame = createContext<PageFrame>({ close() {}, setUp() {} });

export const PageFrameProvider = Frame.Provider;

export function usePageFrame(): PageFrame {
    return useContext(Frame);
}

/**
 * Where the back gesture and Escape lead while the page shows something one
 * level below its start (one conflict of the list); undefined at its start.
 */
export function useUp(up: (() => void) | undefined): void {
    const { setUp } = usePageFrame();
    useLayoutEffect(() => {
        setUp(up);
        return () => setUp(undefined);
    }, [setUp, up]);
}

/** The bar on top of a pane. */
export const Bar: React.FC<{
    title?: string;
    /** The way back; `label` names where it leads. */
    back?: { label?: string; go: () => void };
    /** Only the last pane of a page has the button that closes it. */
    close?: () => void;
    /** The title in the middle, as with a way back. */
    centered?: boolean;
    /** In the middle, in place of a title. */
    children?: React.ReactNode;
}> = ({ title, back, close, centered = back !== undefined, children }) => (
    <header className={`zotflow-bar ${centered ? "is-centered" : ""}`}>
        {back && (
            <button
                type="button"
                className="zotflow-bar-back"
                aria-label={back.label === undefined ? "Back" : undefined}
                onClick={back.go}
            >
                <ObsidianIcon icon="chevron-left" />
                {back.label}
            </button>
        )}
        {title !== undefined && <h2 className="zotflow-bar-title">{title}</h2>}
        {children !== undefined && (
            <div className="zotflow-bar-middle">{children}</div>
        )}
        <span className="zotflow-bar-end">
            {close && <IconButton icon="x" label="Close" onClick={close} />}
        </span>
    </header>
);

/** A page that is one pane: its bar, and its content, which scrolls. */
export const Page: React.FC<React.PropsWithChildren<{ title: string }>> = ({
    title,
    children,
}) => {
    const { back, close } = usePageFrame();
    return (
        <>
            <Bar title={title} back={back && { go: back }} close={close} />
            <div className="zotflow-scroll">{children}</div>
        </>
    );
};
