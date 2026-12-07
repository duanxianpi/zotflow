import { describeWork } from "modules/connection/main/ui/settings-page";
import { confirmDialog } from "ui-kit/confirm";

import type { App } from "obsidian";
import type { PendingWork } from "modules/sync/protocol/rpc";

/** Ask whether to switch connections and leave `work` with the open one. */
export function confirmLeave(app: App, work: PendingWork): Promise<boolean> {
    return confirmDialog(app, {
        title: "Switch connection?",
        message: `This connection still has ${describeWork(work)}. Switching does not lose or move this: it stays here until you switch back.`,
        action: "Switch",
    });
}
