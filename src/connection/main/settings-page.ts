import { CONNECTION_SETTINGS } from "connection/contracts/settings";
import { KEYS_PAGE } from "connection/main/manager";
import { errorMessage } from "shared/error";

import type { SettingDefinitionPage, Setting } from "obsidian";
import type { Logger, Notifier } from "app/main/context";
import type {
    ConnectionManager,
    ConnectionStatus,
} from "connection/main/manager";
import type { Settings, SettingsPage } from "settings/main";

const CONTEXT = "Settings";

/** One line on what the connection is doing. */
export function describeStatus(status: ConnectionStatus): string {
    switch (status.kind) {
        case "noKey":
            return "Not connected";
        case "verifying":
            return "Verifying the API key…";
        case "offline":
            return "Waiting for the network to verify the API key";
        case "rejected":
            return "Zotero did not accept the API key";
        case "connecting":
            return "Opening the library…";
        case "connected":
            return `Connected as ${status.account.username}`;
        case "failed":
            return "Not connected: the library could not be opened";
    }
}

function needsAttention(status: ConnectionStatus): boolean {
    return (
        status.kind === "offline" ||
        status.kind === "rejected" ||
        status.kind === "failed" ||
        (status.kind === "connected" &&
            (status.keyRejected || status.problem !== null))
    );
}

/**
 * The Zotero page of ZotFlow's settings: the Web API key, verified before
 * it is saved, and what the connection is doing. The key cannot be edited
 * while saved: remove it, then enter another.
 */
export class ConnectionSettingsPage implements SettingsPage {
    readonly id = "connection";
    readonly order = 10;
    /** What the user typed and has not verified yet. */
    private draft = "";
    private busy = false;

    constructor(
        private readonly manager: ConnectionManager,
        private readonly settings: Settings,
        private readonly log: Logger,
        private readonly notify: Notifier,
        private readonly redraw: () => void,
    ) {}

    build(): SettingDefinitionPage {
        const status = this.manager.status;
        return {
            type: "page",
            name: "Zotero",
            desc: "Connect to your Zotero library.",
            displayValue: () => describeStatus(this.manager.status),
            status: () =>
                needsAttention(this.manager.status) ? "warning" : null,
            items: [
                {
                    type: "group",
                    heading: "Zotero Web API",
                    items: [
                        {
                            name: "API key",
                            desc: this.keyDescription(status),
                            render: (setting) => this.renderKey(setting),
                        },
                    ],
                },
            ],
        };
    }

    private keyDescription(status: ConnectionStatus): DocumentFragment {
        return createFragment((fragment) => {
            switch (status.kind) {
                case "noKey":
                case "rejected":
                    if (status.kind === "rejected") {
                        fragment.appendText("Zotero did not accept this key. ");
                    }
                    fragment.appendText(
                        "Enter a Zotero API key, then verify it. Create one in ",
                    );
                    fragment.createEl("a", {
                        href: "https://www.zotero.org/settings/keys/new",
                        text: "your Zotero settings",
                    });
                    fragment.appendText(".");
                    return;
                case "connected": {
                    const { account, info } = status;
                    fragment.appendText(
                        `Connected as ${account.username} (user ID ${account.userID}).`,
                    );
                    if (info.legacyDb) {
                        fragment.appendText(
                            " This vault uses the library ZotFlow 1.x downloaded on this device.",
                        );
                    }
                    if (status.keyRejected) {
                        fragment.appendText(
                            " Zotero no longer accepts this key: remove it and enter a new one.",
                        );
                    }
                    if (status.problem !== null) {
                        fragment.appendText(` ${status.problem}.`);
                    }
                    return;
                }
                case "failed":
                    fragment.appendText(status.message);
                    return;
                default:
                    fragment.appendText(`${describeStatus(status)}.`);
            }
        });
    }

    private renderKey(setting: Setting): void {
        const saved = this.settings.get(CONNECTION_SETTINGS).zoteroapikey;
        const hasKey = saved !== "";
        setting.addText((text) => {
            text.setPlaceholder("API key")
                .setValue(hasKey ? saved : this.draft)
                .setDisabled(hasKey || this.busy)
                .onChange((value) => {
                    this.draft = value.trim();
                });
            text.inputEl.type = hasKey ? "password" : "text";
        });
        if (hasKey) {
            setting.addExtraButton((button) =>
                button
                    .setIcon("trash")
                    .setTooltip("Remove the key and disconnect")
                    .setDisabled(this.busy)
                    .onClick(() => void this.remove()),
            );
            return;
        }
        setting.addButton((button) =>
            button
                .setButtonText(this.busy ? "Verifying…" : "Verify")
                .setCta()
                .setDisabled(this.busy)
                .onClick(() => void this.verify()),
        );
    }

    private async verify(): Promise<void> {
        const apiKey = this.draft;
        if (apiKey === "") {
            this.notify.notify("warning", "Enter an API key first.");
            return;
        }
        this.setBusy(true);
        try {
            const account = await this.manager.useKey(apiKey);
            this.draft = "";
            this.notify.notify("success", `Verified as ${account.username}.`);
        } catch (error) {
            this.log.log("warn", "Verifying an API key failed", CONTEXT, error);
            this.notify.notify(
                "error",
                `The key could not be verified: ${errorMessage(error)}`,
                KEYS_PAGE,
            );
        } finally {
            this.setBusy(false);
        }
    }

    private async remove(): Promise<void> {
        this.setBusy(true);
        try {
            await this.manager.removeKey();
            this.notify.notify("info", "Disconnected from Zotero.");
        } catch (error) {
            this.log.log(
                "error",
                "Removing the API key failed",
                CONTEXT,
                error,
            );
            this.notify.notify("error", "The key could not be removed.");
        } finally {
            this.setBusy(false);
        }
    }

    private setBusy(busy: boolean): void {
        this.busy = busy;
        this.redraw();
    }
}
