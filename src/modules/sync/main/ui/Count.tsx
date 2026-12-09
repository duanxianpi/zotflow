import React from "react";

import { ObsidianIcon } from "ui-kit/ObsidianIcon";

import type { PullCount } from "modules/sync/main/library-overview";

/** How many go up to Zotero, or come down; undefined while not known. */
export const Count: React.FC<{
    direction: "up" | "down";
    count: PullCount | undefined;
    title?: string;
}> = ({ direction, count, title }) => (
    <span
        className={`zotflow-sync-count ${direction === "up" ? "is-local" : "is-remote"} ${count === 0 ? "is-zero" : ""}`}
        title={title}
    >
        <ObsidianIcon icon={direction === "up" ? "arrow-up" : "arrow-down"} />
        {count === "loading" || count === undefined
            ? "…"
            : count === "error"
              ? "?"
              : count}
    </span>
);
