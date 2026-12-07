import React from "react";

import { ActivityCenter } from "modules/activity/main/ui/ActivityCenter";
import { ReactModal } from "ui-kit/ReactModal";

import type { App } from "obsidian";
import type { ReactNode } from "react";
import type { ActivityPages } from "modules/activity/main/pages";

/** The Activity Center in an Obsidian modal. */
export class ActivityCenterModal extends ReactModal {
    private requested: { pageId: string | undefined };

    constructor(
        app: App,
        private readonly pages: ActivityPages,
        pageId?: string,
    ) {
        super(app, "ZotFlow Activity Center", "mod-zotflow-ac");
        this.requested = { pageId };
    }

    /** Switch the open modal to `pageId`. */
    show(pageId: string | undefined): void {
        // A new object, so the host sees a request even for the same page.
        this.requested = { pageId };
        this.render();
    }

    protected content(): ReactNode {
        return <ActivityCenter pages={this.pages} requested={this.requested} />;
    }
}
