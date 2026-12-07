import { ConfirmationModal } from "obsidian";

import { describeWork } from "modules/connection/main/ui/settings-page";

import type { App } from "obsidian";
import type { PendingWork } from "modules/sync/protocol/rpc";

/** Ask whether to switch connections and leave `work` with the open one. */
export function confirmLeave(app: App, work: PendingWork): Promise<boolean> {
    return new Promise((resolve) => {
        const modal = new ConfirmationModal(app);
        modal
            .setTitle("Switch connection?")
            .setContent(
                `This connection still has ${describeWork(work)}. Switching does not lose or move this: it stays here until you switch back.`,
            )
            // Closing without a choice is a no; after Switch it changes nothing.
            .setCloseCallback(() => resolve(false));
        modal
            .addButton((button) =>
                button.setButtonText("Switch").onClick(() => resolve(true)),
            )
            .addCancelButton()
            .open();
    });
}
