import { confirmDialog } from "ui-kit/confirm";

import type { App } from "obsidian";

/**
 * Ask before something deleted in desktop Zotero is created there again.
 * Zotero keeps a deletion until it has synced it, also when the item is back
 * under the same key, and then deletes the item on zotero.org. Whether the
 * deletion has synced cannot be seen from here.
 */
export function confirmRecreate(app: App): Promise<boolean> {
    return confirmDialog(app, {
        title: "Has Zotero synced?",
        message:
            "This was deleted in Zotero. If Zotero has not synced since then, sync it before you keep the local copy. Otherwise its next sync can delete the item from zotero.org again. If you do not sync Zotero, you can go ahead.",
        action: "Keep Local",
    });
}
