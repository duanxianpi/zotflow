import { ActivityCenterModal } from "modules/activity/main/ui/modal";
import { ActivityPages, OpenPage } from "modules/activity/main/pages";

import type { App } from "obsidian";
import type { ActivityPage, ActivitySlots } from "modules/activity/main/pages";
import type { Disposable } from "common/lifecycle";

/**
 * The Activity Center: its pages and its one modal. Disposing it closes
 * the modal (the plugin unloads).
 */
export class ActivityHost implements ActivitySlots, Disposable {
    readonly pages = new ActivityPages();
    private readonly openPage = new OpenPage();
    private modal: ActivityCenterModal | undefined;

    constructor(private readonly app: App) {}

    register(page: ActivityPage): Disposable {
        return this.pages.register(page);
    }

    open(pageId?: string): void {
        if (pageId !== undefined) this.openPage.set(pageId);
        if (this.modal?.opened) return;
        // It may still slide out.
        this.modal?.closeNow();
        this.modal = new ActivityCenterModal(
            this.app,
            this.pages,
            this.openPage,
        );
        this.modal.open();
    }

    dispose(): void {
        this.modal?.closeNow();
        this.modal = undefined;
    }
}
