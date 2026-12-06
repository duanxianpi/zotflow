import { CONNECTION_SETTINGS } from "modules/connection/contracts/settings";
import { KEYS_PAGE } from "modules/connection/main/manager";
import { errorMessage } from "common/error";

import type {
    SettingDefinitionItem,
    SettingDefinitionPage,
    SettingGroupItem,
    Setting,
} from "obsidian";
import type { Logger, Notifier } from "app/main/context";
import type { Backend } from "modules/connection/contracts/config";
import type {
    ConnectionManager,
    ConnectionStatus,
    LeaveCheck,
} from "modules/connection/main/manager";
import type { PendingWork } from "modules/sync/contracts/api";
import type { Settings, SettingsPage } from "modules/settings/main";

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
        case "searching":
            return "Looking for desktop Zotero…";
        case "noZotero":
            return "Desktop Zotero not found";
        case "connecting":
            return "Opening the library…";
        case "connected":
            return status.backend === "web"
                ? `Connected as ${status.account.username}`
                : "Connected to desktop Zotero";
        case "failed":
            return "Not connected: the library could not be opened";
    }
}

function needsAttention(status: ConnectionStatus): boolean {
    if (status.kind !== "connected") {
        return (
            status.kind === "offline" ||
            status.kind === "rejected" ||
            status.kind === "noZotero" ||
            status.kind === "failed"
        );
    }
    if (status.problem !== null) return true;
    return status.backend === "web"
        ? status.keyRejected
        : status.zotero.state === "otherDatabase";
}

/** What the Zotero settings page needs. */
export interface ConnectionSettingsPageDeps {
    manager: ConnectionManager;
    settings: Settings;
    log: Logger;
    notify: Notifier;
    redraw: () => void;
    /** Desktop Zotero can be used here (not on a phone or tablet). */
    desktop: boolean;
}

const BACKEND_NAMES: Record<Backend, string> = {
    web: "Zotero Web API (zotero.org)",
    local: "Desktop Zotero on this computer",
};

/**
 * The Zotero page of ZotFlow's settings: how this device reaches Zotero,
 * then, on the Web, the API key, verified before it is saved (it cannot be
 * edited while saved: remove it, then enter another); for desktop Zotero,
 * whether Zotero answers and may take uploads.
 */
export class ConnectionSettingsPage implements SettingsPage {
    readonly id = "connection";
    readonly order = 10;
    /** What the user typed and has not verified yet. */
    private draft = "";
    private busy = false;
    private readonly manager: ConnectionManager;
    private readonly settings: Settings;
    private readonly log: Logger;
    private readonly notify: Notifier;
    private readonly redraw: () => void;

    constructor(private readonly deps: ConnectionSettingsPageDeps) {
        this.manager = deps.manager;
        this.settings = deps.settings;
        this.log = deps.log;
        this.notify = deps.notify;
        this.redraw = deps.redraw;
    }

    build(): SettingDefinitionPage {
        const status = this.manager.status;
        const backend = this.settings.get(CONNECTION_SETTINGS).backend;
        const items: SettingDefinitionItem[] = [];
        if (this.deps.desktop || backend === "local") {
            items.push({
                type: "group",
                items: [
                    {
                        name: "Connect through",
                        desc: "Desktop Zotero needs no API key and works offline, but only on this computer while Zotero is open. Each way keeps its own copy of the library.",
                        render: (setting) => this.renderBackend(setting),
                    },
                ],
            });
        }
        items.push(
            backend === "web"
                ? {
                      type: "group",
                      heading: "Zotero Web API",
                      items: [
                          {
                              name: "API key",
                              desc: this.keyDescription(status),
                              render: (setting) => this.renderKey(setting),
                          },
                      ],
                  }
                : {
                      type: "group",
                      heading: "Desktop Zotero",
                      items: this.localItems(status),
                  },
        );
        return {
            type: "page",
            name: "Zotero",
            desc: "Connect to your Zotero library.",
            displayValue: () => describeStatus(this.manager.status),
            status: () =>
                needsAttention(this.manager.status) ? "warning" : null,
            items,
        };
    }

    private renderBackend(setting: Setting): void {
        const backend = this.settings.get(CONNECTION_SETTINGS).backend;
        setting.addDropdown((dropdown) => {
            for (const option of ["web", "local"] as const) {
                if (option === "local" && !this.deps.desktop) continue;
                dropdown.addOption(option, BACKEND_NAMES[option]);
            }
            dropdown
                .setValue(backend)
                .setDisabled(this.busy)
                .onChange((value) => void this.switchBackend(value as Backend));
        });
    }

    private async switchBackend(backend: Backend): Promise<void> {
        this.setBusy(true);
        try {
            this.tellLeave(await this.manager.useBackend(backend));
        } catch (error) {
            this.log.log(
                "error",
                "Switching the backend failed",
                CONTEXT,
                error,
            );
            this.notify.notify(
                "error",
                `ZotFlow could not switch: ${errorMessage(error)}`,
            );
        } finally {
            this.setBusy(false);
        }
    }

    private localItems(status: ConnectionStatus): SettingGroupItem[] {
        const zotero =
            status.kind === "connected" && status.backend === "local"
                ? status.zotero
                : null;
        const items: SettingGroupItem[] = [
            {
                name: "Zotero",
                desc: this.zoteroDescription(status),
                render: (setting) => {
                    setting.addExtraButton((button) =>
                        button
                            .setIcon("refresh-cw")
                            .setTooltip("Check again")
                            .setDisabled(this.busy)
                            .onClick(() => void this.checkAgain()),
                    );
                },
            },
        ];
        if (zotero?.other) {
            items.push({
                name: "Another Zotero database",
                desc: `Desktop Zotero now serves another database (${zotero.other.serverID}). This vault keeps the library it downloaded from the previous one until you switch.`,
                render: (setting) => {
                    setting.addButton((button) =>
                        button
                            .setButtonText("Use this Zotero")
                            .setDisabled(this.busy)
                            .onClick(() => void this.useOtherZotero()),
                    );
                },
            });
        }
        if (zotero !== null) {
            items.push({
                name: "Uploads",
                desc: zotero.canUpload
                    ? "Zotero allows ZotFlow to upload the changes you make in Obsidian."
                    : "ZotFlow reads your library. To upload the changes you make in Obsidian, click Authorize, then choose Always Allow in the dialog Zotero shows.",
                render: (setting) => {
                    if (zotero.canUpload) return;
                    setting.addButton((button) =>
                        button
                            .setButtonText(
                                this.busy ? "Waiting for Zotero…" : "Authorize",
                            )
                            .setCta()
                            .setDisabled(this.busy)
                            .onClick(() => void this.authorize()),
                    );
                },
            });
        }
        return items;
    }

    private zoteroDescription(status: ConnectionStatus): string {
        switch (status.kind) {
            case "noZotero":
                return `${status.message} Start Zotero 7 or later on this computer, then check again.`;
            case "connected": {
                if (status.backend !== "local") return describeStatus(status);
                const base = `Connected to desktop Zotero (database ${status.info.serverID}).`;
                const { zotero } = status;
                const extra =
                    zotero.state === "absent"
                        ? ` ${zotero.problem ?? "Desktop Zotero is not running."} ZotFlow shows what it downloaded before; it syncs once Zotero answers.`
                        : "";
                return `${base}${extra}${status.problem === null ? "" : ` ${status.problem}.`}`;
            }
            case "failed":
                return status.message;
            default:
                return `${describeStatus(status)}.`;
        }
    }

    private async checkAgain(): Promise<void> {
        this.setBusy(true);
        try {
            await this.manager.checkZotero();
        } finally {
            this.setBusy(false);
        }
    }

    private async useOtherZotero(): Promise<void> {
        this.setBusy(true);
        try {
            this.tellLeave(await this.manager.useOtherZotero());
        } catch (error) {
            this.log.log(
                "error",
                "Switching Zotero databases failed",
                CONTEXT,
                error,
            );
            this.notify.notify(
                "error",
                `ZotFlow could not switch: ${errorMessage(error)}`,
            );
        } finally {
            this.setBusy(false);
        }
    }

    private async authorize(): Promise<void> {
        this.setBusy(true);
        this.notify.notify(
            "info",
            "Zotero asks whether ZotFlow may upload changes: answer in Zotero.",
        );
        try {
            const answer = await this.manager.authorize();
            switch (answer.status) {
                case "granted":
                    this.notify.notify(
                        "success",
                        "Zotero allows ZotFlow to upload changes.",
                    );
                    break;
                case "single-use":
                    this.notify.notify(
                        "warning",
                        "Zotero allowed a single upload, which ZotFlow does not use. Click Authorize again and choose Always Allow.",
                    );
                    break;
                case "denied":
                    this.notify.notify(
                        "info",
                        "Zotero did not allow uploads. ZotFlow keeps reading your library.",
                    );
                    break;
                case "busy":
                    this.notify.notify(
                        "warning",
                        `Zotero asks to wait ${answer.retryAfterSeconds} seconds before asking again.`,
                    );
                    break;
            }
        } catch (error) {
            this.log.log(
                "warn",
                "Authorizing with Zotero failed",
                CONTEXT,
                error,
            );
            this.notify.notify(
                "error",
                `ZotFlow could not ask Zotero: ${errorMessage(error)}`,
            );
        } finally {
            this.setBusy(false);
        }
    }

    /** Tell the user what a switch did with the work left behind (Z3). */
    private tellLeave(check: LeaveCheck): void {
        if (!check.allowed) {
            this.notify.notify(
                "warning",
                `Sync first: this connection has ${describeWork(check.pending)}. Switch once they are done.`,
            );
        } else if (check.setAside !== null) {
            this.notify.notify(
                "info",
                `${capitalize(describeWork(check.setAside))} stay with the previous connection, which cannot sync now. Switch back to finish them.`,
            );
        }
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
                    if (status.backend !== "web") return;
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

/** "2 changes to upload and 1 conflict to resolve". */
export function describeWork(work: PendingWork): string {
    const parts: string[] = [];
    if (work.pushCount > 0) {
        parts.push(
            `${work.pushCount} ${work.pushCount === 1 ? "change" : "changes"} to upload`,
        );
    }
    if (work.conflictCount > 0) {
        parts.push(
            `${work.conflictCount} ${work.conflictCount === 1 ? "conflict" : "conflicts"} to resolve`,
        );
    }
    return parts.join(" and ");
}

function capitalize(text: string): string {
    return text.charAt(0).toUpperCase() + text.slice(1);
}
