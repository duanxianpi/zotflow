import React from "react";

import { Button } from "ui-kit/Button";

import type { Loaded } from "common/loader";

/**
 * A page's data once it is read; until then, or instead, why it is not
 * there. After a failed read the older data stays, under the error.
 */
export function LoadedView<T>({
    loaded,
    what,
    retry,
    children,
}: {
    loaded: Loaded<T>;
    /** What is read, as in "Could not load the conflicts". */
    what: string;
    retry: () => void;
    children: (data: T) => React.ReactNode;
}): React.ReactElement {
    const { data, error, disconnected } = loaded;
    return (
        <>
            {error !== undefined && (
                <div className="zotflow-message is-error" role="alert">
                    <span>
                        Could not load {what}: {error}
                    </span>
                    <Button onClick={retry}>Try again</Button>
                </div>
            )}
            {disconnected && (
                <div className="zotflow-message">
                    Connect to Zotero in ZotFlow's settings first.
                </div>
            )}
            {data === undefined && error === undefined && !disconnected && (
                <div className="zotflow-message" aria-busy>
                    Loading
                </div>
            )}
            {data !== undefined && children(data)}
        </>
    );
}
