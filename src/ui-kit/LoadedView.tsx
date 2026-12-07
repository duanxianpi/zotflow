import React from "react";

import { ObsidianIcon } from "ui-kit/ObsidianIcon";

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
                <div className="zotflow-sync-reminder">
                    <ObsidianIcon icon="alert-triangle" />
                    <span>
                        Could not load {what}: {error}
                    </span>
                    <button onClick={retry}>Try again</button>
                </div>
            )}
            {disconnected && (
                <div className="zotflow-sync-empty">
                    <ObsidianIcon icon="info" />
                    <span>Connect to Zotero in ZotFlow's settings first.</span>
                </div>
            )}
            {data === undefined && error === undefined && !disconnected && (
                <div className="zotflow-sync-empty">
                    <ObsidianIcon icon="loader" className="zotflow-spin" />
                    <span>Loading...</span>
                </div>
            )}
            {data !== undefined && children(data)}
        </>
    );
}
