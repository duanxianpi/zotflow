import React from "react";

import { ActivityCenter } from "modules/activity/main/ui/ActivityCenter";
import { PageModal } from "ui-kit/PageModal";

import type { App } from "obsidian";
import type { ReactNode } from "react";
import type { ActivityPages, OpenPage } from "modules/activity/main/pages";

/** The Activity Center in an Obsidian modal. */
export class ActivityCenterModal extends PageModal {
    /** Set by the Activity Center: it knows its levels at its present size. */
    private readonly goUp = { current: () => false };

    constructor(
        app: App,
        private readonly pages: ActivityPages,
        private readonly openPage: OpenPage,
    ) {
        super(app, "ZotFlow Activity Center");
    }

    protected up(): boolean {
        return this.goUp.current();
    }

    protected content(): ReactNode {
        return (
            <ActivityCenter
                pages={this.pages}
                openPage={this.openPage}
                goUp={this.goUp}
                close={() => this.close()}
            />
        );
    }
}
