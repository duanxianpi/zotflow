import { ConfirmationModal } from "obsidian";

import type { App } from "obsidian";

export interface ConfirmOptions {
    /** The question: "Switch connection?" */
    title: string;
    /** What happens, and what does not. */
    message: string;
    /** The button that says yes, named after what it does: "Switch". */
    action: string;
    /** The action deletes or discards something: a red button. */
    destructive?: boolean;
}

/**
 * Ask before an action; resolves to whether to go ahead. Closing the dialog
 * without a choice is a no. The UI review lists every call: give the texts
 * here, in an object literal.
 */
export function confirmDialog(
    app: App,
    { title, message, action, destructive = false }: ConfirmOptions,
): Promise<boolean> {
    return new Promise((resolve) => {
        const modal = new ConfirmationModal(app);
        modal
            .setTitle(title)
            .setContent(message)
            // After the action's click this changes nothing.
            .setCloseCallback(() => resolve(false));
        modal
            .addClass("zotflow-modal")
            .addClass("zotflow-confirm")
            // The action, then Cancel: Obsidian's own order.
            .addButton((button) => {
                button
                    .setButtonText(action)
                    .setCta()
                    .onClick(() => resolve(true));
                if (destructive) button.setDestructive();
            })
            .addCancelButton()
            .open();
    });
}
