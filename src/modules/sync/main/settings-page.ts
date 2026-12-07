import { coalesced } from "modules/sync/main/coalesced";
import { storedMode, SYNC_SETTINGS } from "modules/sync/main/settings";
import { effectiveMode } from "modules/sync/core/modes";
import { errorMessage, ZotFlowError, ZotFlowErrorCode } from "common/error";

import type {
    Setting,
    SettingDefinitionPage,
    SettingGroupItem,
} from "obsidian";
import type { AsyncFacade } from "app/protocol/connection";
import type { Logger, Notifier } from "app/main/context";
import type { Settings, SettingsPage } from "modules/settings/main";
import type { LibrarySyncMode } from "modules/sync/core/sync";
import type { LibraryRow } from "modules/sync/protocol/libraries";
import type { SyncFacade } from "modules/sync/protocol/rpc";

const CONTEXT = "Settings";

const MODE_LABELS: Record<LibrarySyncMode, string> = {
    bidirectional: "Bidirectional",
    readonly: "Read-only",
    ignored: "Ignored",
};

export interface SyncSettingsPageDeps {
    sync: Pick<AsyncFacade<SyncFacade>, "libraries" | "refreshAccount">;
    settings: Settings;
    log: Logger;
    notify: Notifier;
    redraw: () => void;
}

/** What a library is and what the account may do there, in one line. */
export function describeLibrary(
    library: Pick<
        LibraryRow,
        "type" | "canRead" | "canWrite" | "hasNotesAccess"
    >,
): string {
    const kind = library.type === "user" ? "Personal" : "Group";
    if (!library.canRead) return `${kind} · No access`;
    return [
        kind,
        library.canWrite ? "Read and write" : "Read only",
        ...(library.hasNotesAccess ? [] : ["No access to notes"]),
    ].join(" · ");
}

/** What the page shows of the libraries, to tell whether it changed. */
function shown(libraries: LibraryRow[] | null): string {
    return JSON.stringify(
        libraries?.map((l) => [
            l.id,
            l.name,
            describeLibrary(l),
            l.allowedModes,
        ]) ?? null,
    );
}

/**
 * The Sync page of ZotFlow's settings: the account's libraries, what the
 * account may do in each, and how each syncs. A mode is stored only when
 * the user picks one; a library without one shows, and syncs with, its
 * default.
 */
export class SyncSettingsPage implements SettingsPage {
    readonly id = "sync";
    readonly order = 15;
    /** Null while no connection answers. */
    private libraries: LibraryRow[] | null = null;
    private busy = false;
    /** Read the stored libraries again (no request to Zotero). */
    readonly load: () => Promise<void>;

    constructor(private readonly deps: SyncSettingsPageDeps) {
        this.load = coalesced(() => this.read());
    }

    build(): SettingDefinitionPage {
        const libraries = this.libraries;
        return {
            type: "page",
            name: "Sync",
            desc: "Choose which libraries sync, and how.",
            displayValue: () => this.summary(),
            items: [
                {
                    type: "list",
                    heading: "Libraries",
                    emptyState:
                        libraries === null
                            ? "Connect to Zotero first."
                            : "No libraries yet. Refresh to get them from Zotero.",
                    items: (libraries ?? []).map(
                        (library): SettingGroupItem => ({
                            name: library.name,
                            desc: describeLibrary(library),
                            render: (setting) =>
                                this.renderMode(setting, library),
                        }),
                    ),
                },
                {
                    type: "group",
                    items: [
                        {
                            name: "Refresh libraries",
                            desc: "Ask Zotero for your groups and what you may do in each. Every sync does this too.",
                            visible: () => this.libraries !== null,
                            render: (setting) => this.renderRefresh(setting),
                        },
                    ],
                },
            ],
        };
    }

    private summary(): string {
        if (this.libraries === null) return "Not connected";
        const syncing = this.libraries.filter(
            (library) => this.modeOf(library) !== "ignored",
        ).length;
        return `${syncing} of ${this.libraries.length} libraries`;
    }

    /** The mode now: the settings may have changed since the rows were read. */
    private modeOf(library: LibraryRow): LibrarySyncMode {
        return effectiveMode(
            storedMode(this.deps.settings.get(SYNC_SETTINGS), library.id),
            {
                defaultMode: library.defaultMode,
                allowed: library.allowedModes,
            },
        );
    }

    private renderMode(setting: Setting, library: LibraryRow): void {
        setting.settingEl.title = `ID: ${library.id}`;
        setting.addDropdown((dropdown) => {
            for (const mode of library.allowedModes)
                dropdown.addOption(mode, MODE_LABELS[mode]);
            dropdown
                .setValue(this.modeOf(library))
                .setDisabled(library.allowedModes.length < 2)
                .onChange(
                    (value) =>
                        void this.setMode(library, value as LibrarySyncMode),
                );
        });
    }

    private renderRefresh(setting: Setting): void {
        setting.addButton((button) =>
            button
                .setButtonText(this.busy ? "Refreshing…" : "Refresh")
                .setDisabled(this.busy)
                .onClick(() => void this.refresh()),
        );
    }

    private async setMode(
        library: LibraryRow,
        mode: LibrarySyncMode,
    ): Promise<void> {
        const { settings, log, notify } = this.deps;
        try {
            await settings.update(SYNC_SETTINGS, {
                librariesConfig: {
                    ...settings.get(SYNC_SETTINGS).librariesConfig,
                    [library.id]: { mode },
                },
            });
        } catch (error) {
            log.log("error", "Saving a sync mode failed", CONTEXT, error);
            notify.notify(
                "error",
                `The sync mode could not be saved: ${errorMessage(error)}`,
            );
            this.deps.redraw();
        }
    }

    /** Ask Zotero for the account's libraries, then show them. */
    async refresh(): Promise<void> {
        const { sync, log, notify, redraw } = this.deps;
        this.busy = true;
        redraw();
        try {
            await sync.refreshAccount();
            await this.load();
        } catch (error) {
            log.log("warn", "Refreshing the libraries failed", CONTEXT, error);
            notify.notify(
                "error",
                `The libraries could not be refreshed: ${errorMessage(error)}`,
            );
        } finally {
            this.busy = false;
            redraw();
        }
    }

    private async read(): Promise<void> {
        const before = shown(this.libraries);
        try {
            this.libraries = await this.deps.sync.libraries();
        } catch (error) {
            this.libraries = null;
            const expected =
                ZotFlowError.isZotFlowError(error) &&
                (error.code === ZotFlowErrorCode.NOT_CONNECTED ||
                    error.code === ZotFlowErrorCode.STALE_CONNECTION);
            if (!expected)
                this.deps.log.log(
                    "error",
                    "Reading the libraries failed",
                    CONTEXT,
                    error,
                );
        }
        // Drawing the tab again would take the focus from a field in use.
        if (shown(this.libraries) !== before) this.deps.redraw();
    }
}
