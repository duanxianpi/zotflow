import React, { useSyncExternalStore } from "react";

import { LogsPage } from "modules/log/main/ui/LogsPage";

import type { ActivityPage } from "modules/activity/main";
import type { LogList } from "modules/log/main/log-buffer";

/** The Activity Center's Logs page. */
export function logsPage(log: LogList): ActivityPage {
    return {
        id: "logs",
        // After every page that does something.
        order: 90,
        label: "Logs",
        icon: "scroll-text",
        useStatus: () => {
            const errors = useSyncExternalStore(
                log.subscribe,
                log.getEntries,
            ).filter(({ level }) => level === "error").length;
            return errors === 0
                ? {}
                : {
                      note: errors === 1 ? "1 error" : `${errors} errors`,
                      short: `${errors}`,
                  };
        },
        Component: () => <LogsPage log={log} />,
    };
}
