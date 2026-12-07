import { Modal } from "obsidian";
import React from "react";
import { createRoot } from "react-dom/client";

import { ActivityCenter } from "modules/activity/main/ui/ActivityCenter";

import type { App } from "obsidian";
import type { Root } from "react-dom/client";
import type { ActivityPages } from "modules/activity/main/pages";

/** The Activity Center in an Obsidian modal. */
export class ActivityCenterModal extends Modal {
    private root: Root | null = null;
    private requested: { pageId: string | undefined };
    private isOpen = false;

    constructor(
        app: App,
        private readonly pages: ActivityPages,
        pageId?: string,
    ) {
        super(app);
        this.requested = { pageId };
        this.setTitle("ZotFlow Activity Center");
    }

    get opened(): boolean {
        return this.isOpen;
    }

    /** Switch the open modal to `pageId`. */
    show(pageId: string | undefined): void {
        // A new object, so the host sees a request even for the same page.
        this.requested = { pageId };
        this.render();
    }

    override onOpen(): void {
        this.isOpen = true;
        this.modalEl.addClass("zotflow-modal", "mod-zotflow-ac");
        this.contentEl.empty();
        this.root = createRoot(this.contentEl);
        this.render();
    }

    override onClose(): void {
        this.isOpen = false;
        this.root?.unmount();
        this.root = null;
        this.contentEl.empty();
    }

    private render(): void {
        this.root?.render(
            <React.StrictMode>
                <ActivityCenter pages={this.pages} requested={this.requested} />
            </React.StrictMode>,
        );
    }
}
