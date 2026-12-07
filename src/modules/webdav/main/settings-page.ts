import { CONNECTION_SETTINGS } from "modules/connection/main";
import { WEBDAV_SETTINGS } from "modules/webdav/main/settings";
import { errorMessage } from "common/error";

import type { SettingDefinitionPage, Setting } from "obsidian";
import type { Logger, Notifier } from "app/main/context";
import type { Settings, SettingsPage } from "modules/settings/main";
import type { WebDavFacade } from "modules/webdav/protocol/rpc";

const CONTEXT = "Settings";

interface Draft {
    url: string;
    user: string;
    password: string;
}

/**
 * The WebDAV page: credentials are checked against the server before they
 * are saved, and cannot be edited while saved (disconnect first). Turning
 * WebDAV off forgets them. Shown on a Web connection only: desktop Zotero
 * gets the files itself.
 */
export class WebDavSettingsPage implements SettingsPage {
    readonly id = "webdav";
    readonly order = 20;
    private draft: Draft = { url: "", user: "", password: "" };
    private busy = false;

    constructor(
        private readonly settings: Settings,
        private readonly webdav: { verify: WebDavFacade["verify"] },
        private readonly log: Logger,
        private readonly notify: Notifier,
        private readonly redraw: () => void,
    ) {}

    build(): SettingDefinitionPage {
        const values = () => this.settings.get(WEBDAV_SETTINGS);
        const enabled = () => values().useWebDav;
        const saved = () => values().webDavUrl !== "";
        return {
            type: "page",
            name: "WebDAV",
            visible: () =>
                this.settings.get(CONNECTION_SETTINGS).backend === "web",
            desc: "Read attachment files from your own WebDAV server instead of Zotero storage.",
            displayValue: () =>
                !enabled() ? "Off" : saved() ? "Connected" : "Not set up",
            items: [
                {
                    type: "group",
                    items: [
                        {
                            name: "Use WebDAV",
                            desc: "Zotero's file syncing is set to WebDAV, and attachment files should come from there.",
                            render: (setting) => this.renderToggle(setting),
                        },
                        {
                            name: "Server URL",
                            desc: "The folder Zotero syncs to, such as https://dav.example.com/zotero/",
                            visible: enabled,
                            render: (setting) =>
                                this.renderText(setting, "url", "https://…"),
                        },
                        {
                            name: "User name",
                            visible: enabled,
                            render: (setting) =>
                                this.renderText(setting, "user", "User name"),
                        },
                        {
                            name: "Password",
                            visible: enabled,
                            render: (setting) => this.renderPassword(setting),
                        },
                    ],
                },
            ],
        };
    }

    private renderToggle(setting: Setting): void {
        setting.addToggle((toggle) =>
            toggle
                .setValue(this.settings.get(WEBDAV_SETTINGS).useWebDav)
                .setDisabled(this.busy)
                .onChange((value) => void this.setEnabled(value)),
        );
    }

    private renderText(
        setting: Setting,
        field: "url" | "user",
        placeholder: string,
    ): void {
        const values = this.settings.get(WEBDAV_SETTINGS);
        const saved = values.webDavUrl !== "";
        setting.addText((text) =>
            text
                .setPlaceholder(placeholder)
                .setValue(
                    saved
                        ? field === "url"
                            ? values.webDavUrl
                            : values.webDavUser
                        : this.draft[field],
                )
                .setDisabled(saved || this.busy)
                .onChange((value) => {
                    this.draft[field] = value.trim();
                }),
        );
    }

    private renderPassword(setting: Setting): void {
        const saved = this.settings.get(WEBDAV_SETTINGS).webDavUrl !== "";
        setting.addText((text) => {
            text.setPlaceholder("Password")
                .setValue(saved ? "••••••••" : this.draft.password)
                .setDisabled(saved || this.busy)
                .onChange((value) => {
                    this.draft.password = value;
                });
            text.inputEl.type = "password";
        });
        if (saved) {
            setting.addButton((button) =>
                button
                    .setButtonText("Disconnect")
                    .setDestructive()
                    .setDisabled(this.busy)
                    .onClick(() => void this.disconnect()),
            );
            return;
        }
        setting.addButton((button) =>
            button
                .setButtonText(this.busy ? "Checking…" : "Verify and save")
                .setCta()
                .setDisabled(this.busy)
                .onClick(() => void this.verify()),
        );
    }

    private async setEnabled(useWebDav: boolean): Promise<void> {
        await this.run("Changing the WebDAV setting failed", async () => {
            if (useWebDav) {
                await this.settings.update(WEBDAV_SETTINGS, { useWebDav });
                return;
            }
            this.draft = { url: "", user: "", password: "" };
            await this.forget(false);
        });
    }

    private async verify(): Promise<void> {
        const { url, user, password } = this.draft;
        if (url === "" || user === "" || password === "") {
            this.notify.notify(
                "warning",
                "Enter the server URL, user name and password.",
            );
            return;
        }
        await this.run("Checking the WebDAV server failed", async () => {
            await this.webdav.verify({ url, user, password });
            await this.settings.update(WEBDAV_SETTINGS, {
                webDavUrl: url,
                webDavUser: user,
                webdavpassword: password,
            });
            this.draft = { url: "", user: "", password: "" };
            this.notify.notify("success", "WebDAV connected.");
        });
    }

    private async disconnect(): Promise<void> {
        await this.run("Disconnecting WebDAV failed", async () => {
            await this.forget(true);
            this.notify.notify("info", "WebDAV disconnected.");
        });
    }

    /** Clear the saved credentials; `useWebDav` as given. */
    private async forget(useWebDav: boolean): Promise<void> {
        await this.settings.update(WEBDAV_SETTINGS, {
            useWebDav,
            webDavUrl: "",
            webDavUser: "",
            webdavpassword: "",
        });
    }

    private async run(
        failure: string,
        task: () => Promise<void>,
    ): Promise<void> {
        this.busy = true;
        this.redraw();
        try {
            await task();
        } catch (error) {
            this.log.log("warn", failure, CONTEXT, error);
            this.notify.notify("error", `${failure}: ${errorMessage(error)}`);
        } finally {
            this.busy = false;
            this.redraw();
        }
    }
}
