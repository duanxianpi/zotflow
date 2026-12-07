import { effectiveMode } from "modules/library/core/modes";
import { LIBRARY_SETTINGS, storedMode } from "modules/library/main/settings";
import { ZOTERO_PAGE } from "modules/settings/core/page-ids";
import { errorMessage, ZotFlowError, ZotFlowErrorCode } from "common/error";
import { Loader } from "common/loader";

import type {
    Setting,
    SettingDefinitionItem,
    SettingGroupItem,
} from "obsidian";
import type { AsyncFacade } from "app/protocol/connection";
import type { Logger, Notifier } from "app/main/context";
import type { Loaded } from "common/loader";
import type { Settings, SettingsSection } from "modules/settings/main";
import type { LibrarySyncMode } from "modules/library/core/modes";
import type { LibraryInfo } from "modules/library/protocol/libraries";
import type { LibrariesFacade } from "modules/library/protocol/rpc";

const CONTEXT = "Settings";

const MODE_LABELS: Record<LibrarySyncMode, string> = {
    bidirectional: "Bidirectional",
    readonly: "Read-only",
    ignored: "Ignored",
};

export interface LibrarySettingsSectionDeps {
    libraries: Pick<AsyncFacade<LibrariesFacade>, "list" | "refreshAccount">;
    settings: Settings;
    log: Logger;
    notify: Notifier;
    redraw: () => void;
}

const MODE_ACCESS: Record<LibrarySyncMode, string> = {
    bidirectional: "read, write",
    readonly: "read",
    ignored: "no access",
};

/**
 * What a library is and what ZotFlow does there in `mode`. What it could do
 * at most shows in the modes the user may pick.
 */
export function describeLibrary(
    library: Pick<LibraryInfo, "type" | "hasNotesAccess">,
    mode: LibrarySyncMode,
): string {
    const kind = library.type === "user" ? "Personal" : "Group";
    const notes =
        mode === "ignored" || library.hasNotesAccess ? "" : ", no notes";
    return `${kind} (${MODE_ACCESS[mode]}${notes})`;
}

/** Why refreshing failed, for the user. */
function refreshFailure(error: unknown): string {
    const retryAt =
        ZotFlowError.isZotFlowError(error) &&
        error.code === ZotFlowErrorCode.API_LIMIT
            ? error.data?.retryAt
            : undefined;
    if (typeof retryAt !== "number")
        return `The libraries could not be refreshed: ${errorMessage(error)}`;
    if (retryAt - Date.now() <= 60_000)
        return "Zotero is busy. Try again in a minute.";
    const time = new Date(retryAt).toLocaleString("en-US", {
        dateStyle: "medium",
        timeStyle: "short",
    });
    return `Zotero is busy. Try again after ${time}.`;
}

/** What the section shows of the libraries, to tell whether it changed. */
function shown({ data, error, disconnected }: Loaded<LibraryInfo[]>): string {
    return JSON.stringify([
        error ?? null,
        disconnected,
        data?.map((l) => [
            l.id,
            l.type,
            l.name,
            l.hasNotesAccess,
            l.allowedModes,
            l.defaultMode,
        ]) ?? null,
    ]);
}

/**
 * The libraries in ZotFlow's settings: which the account has, what it may
 * do in each, and how each syncs. A mode is stored only when
 * the user picks one; a library without one shows, and syncs with, its
 * default.
 */
export class LibrarySettingsSection implements SettingsSection {
    readonly id = "library";
    readonly page = ZOTERO_PAGE;
    readonly order = 10;
    private readonly loader: Loader<LibraryInfo[]>;
    /** What the tab was last drawn for (`shown`). */
    private drawn: string;
    private busy = false;

    constructor(private readonly deps: LibrarySettingsSectionDeps) {
        this.loader = new Loader(
            () => deps.libraries.list(),
            (error) =>
                deps.log.log(
                    "error",
                    "Reading the libraries failed",
                    CONTEXT,
                    error,
                ),
        );
        this.drawn = shown(this.loader.get());
    }

    /**
     * Read the stored libraries again (no request to Zotero). `connection`:
     * another one serves, and what was read before is not its data.
     */
    async load({ connection = false } = {}): Promise<void> {
        if (connection) this.loader.reset();
        await this.loader.load();
        // Drawing the tab again would take the focus from a field in use.
        const now = shown(this.loader.get());
        if (now === this.drawn) return;
        this.drawn = now;
        this.deps.redraw();
    }

    build(): SettingDefinitionItem[] {
        const loaded = this.loader.get();
        const { data, error, disconnected } = loaded;
        this.drawn = shown(loaded);
        return [
            {
                type: "list",
                heading: "Libraries",
                emptyState: disconnected
                    ? "Connect to Zotero first."
                    : "Loading…",
                items:
                    data === undefined && error === undefined
                        ? []
                        : [
                              this.refreshRow(error),
                              ...(data ?? []).map((library) =>
                                  this.libraryRow(library),
                              ),
                          ],
            },
        ];
    }

    private refreshRow(error: string | undefined): SettingGroupItem {
        return {
            name: "Refresh libraries",
            desc:
                error === undefined
                    ? undefined
                    : `Could not load the libraries: ${error}`,
            render: (setting) => this.renderRefresh(setting),
        };
    }

    private libraryRow(library: LibraryInfo): SettingGroupItem {
        return {
            name: library.name,
            desc: describeLibrary(library, this.modeOf(library)),
            render: (setting) => this.renderMode(setting, library),
        };
    }

    /** The mode now: the settings may have changed since the rows were read. */
    private modeOf(library: LibraryInfo): LibrarySyncMode {
        return effectiveMode(
            storedMode(this.deps.settings.get(LIBRARY_SETTINGS), library.id),
            {
                defaultMode: library.defaultMode,
                allowed: library.allowedModes,
            },
        );
    }

    private renderMode(setting: Setting, library: LibraryInfo): void {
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
        library: LibraryInfo,
        mode: LibrarySyncMode,
    ): Promise<void> {
        const { settings, log, notify } = this.deps;
        try {
            await settings.update(LIBRARY_SETTINGS, {
                librariesConfig: {
                    ...settings.get(LIBRARY_SETTINGS).librariesConfig,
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
        const { libraries, log, notify, redraw } = this.deps;
        this.busy = true;
        redraw();
        try {
            await libraries.refreshAccount();
            await this.load();
        } catch (error) {
            log.log("warn", "Refreshing the libraries failed", CONTEXT, error);
            notify.notify("error", refreshFailure(error));
        } finally {
            this.busy = false;
            redraw();
        }
    }
}
