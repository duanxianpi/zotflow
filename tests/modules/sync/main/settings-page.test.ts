/** The Sync settings page: each library, its access, and its mode. */
import { describe, expect, test, vi } from "vitest";

import { SYNC_SETTINGS } from "modules/sync/main/settings";
import {
    describeLibrary,
    SyncSettingsPage,
} from "modules/sync/main/settings-page";
import { ZotFlowError, ZotFlowErrorCode } from "common/error";

import { memorySettings } from "../../settings/main/memory-settings";

import type { Setting, SettingDefinitionGroup } from "obsidian";
import type { LibrarySyncMode } from "modules/sync/core/sync";
import type { LibraryRow } from "modules/sync/protocol/libraries";

function library(
    id: number,
    name: string,
    canWrite: boolean,
    defaultMode: LibrarySyncMode = canWrite ? "bidirectional" : "readonly",
): LibraryRow {
    return {
        id,
        type: "group",
        name,
        canRead: true,
        canWrite,
        hasNotesAccess: true,
        allowedModes: canWrite
            ? ["bidirectional", "readonly", "ignored"]
            : ["readonly", "ignored"],
        defaultMode,
        mode: defaultMode,
        syncedAt: "",
        pushCount: 0,
        conflictCount: 0,
    };
}

/** A `Setting` that records its dropdown. */
function fakeSetting() {
    const dropdown = {
        options: [] as string[],
        value: "",
        change: (_value: string): void => {},
        addOption(value: string) {
            this.options.push(value);
            return this;
        },
        setValue(value: string) {
            this.value = value;
            return this;
        },
        setDisabled() {
            return this;
        },
        onChange(change: (value: string) => void) {
            this.change = change;
            return this;
        },
    };
    const setting = {
        settingEl: {},
        addDropdown: (build: (d: typeof dropdown) => void) => build(dropdown),
    } as unknown as Setting;
    return { setting, dropdown };
}

async function setup(rows: LibraryRow[]) {
    const settings = await memorySettings([SYNC_SETTINGS]);
    const sync = {
        libraries: vi.fn(async () => rows),
        refreshAccount: vi.fn(async () => ({
            userID: 1,
            username: "",
            displayName: "",
            libraryIDs: [],
        })),
    };
    const notify = { notify: vi.fn() };
    const log = { log: vi.fn() };
    const redraw = vi.fn();
    const page = new SyncSettingsPage({ sync, settings, log, notify, redraw });
    const list = () => page.build().items![0] as SettingDefinitionGroup;
    const dropdowns = () =>
        list().items!.map((item) => {
            const { setting, dropdown } = fakeSetting();
            (item as unknown as { render: (s: Setting) => void }).render(
                setting,
            );
            return dropdown;
        });
    const summary = () =>
        (page.build().displayValue as unknown as () => string)();
    return {
        page,
        settings,
        sync,
        notify,
        log,
        redraw,
        list,
        dropdowns,
        summary,
    };
}

describe("SyncSettingsPage", () => {
    test("a library without a stored mode shows its default, and none is stored", async () => {
        const t = await setup([
            library(7, "Shared", true),
            library(8, "Read", false),
        ]);
        await t.page.load();

        expect(t.list().items!.map((i) => i.name)).toEqual(["Shared", "Read"]);
        expect(t.dropdowns().map((d) => [d.value, d.options])).toEqual([
            ["bidirectional", ["bidirectional", "readonly", "ignored"]],
            ["readonly", ["readonly", "ignored"]],
        ]);
        expect(t.summary()).toBe("2 of 2 libraries");
        expect(t.settings.get(SYNC_SETTINGS).librariesConfig).toEqual({});
    });

    test("a picked mode is stored beside the others", async () => {
        const t = await setup([library(7, "Shared", true)]);
        await t.settings.update(SYNC_SETTINGS, {
            librariesConfig: { 99: { mode: "readonly" } },
        });
        await t.page.load();

        t.dropdowns()[0]!.change("ignored");

        await vi.waitFor(() =>
            expect(t.settings.get(SYNC_SETTINGS).librariesConfig).toEqual({
                7: { mode: "ignored" },
                99: { mode: "readonly" },
            }),
        );
        expect(t.dropdowns()[0]!.value).toBe("ignored");
        expect(t.summary()).toBe("0 of 1 libraries");
    });

    test("a stored mode beyond the access shows the default, and stays stored", async () => {
        const t = await setup([library(8, "Read", false)]);
        await t.settings.update(SYNC_SETTINGS, {
            librariesConfig: { 8: { mode: "bidirectional" } },
        });
        await t.page.load();

        expect(t.dropdowns()[0]!.value).toBe("readonly");
        expect(t.settings.get(SYNC_SETTINGS).librariesConfig).toEqual({
            8: { mode: "bidirectional" },
        });
    });

    test("redraws only when what it shows changed", async () => {
        const t = await setup([library(7, "Shared", true)]);
        await t.page.load();
        expect(t.redraw).toHaveBeenCalledTimes(1);

        t.sync.libraries.mockResolvedValue([
            { ...library(7, "Shared", true), syncedAt: "now", pushCount: 3 },
        ]);
        await t.page.load();
        expect(t.redraw).toHaveBeenCalledTimes(1);

        t.sync.libraries.mockResolvedValue([library(7, "Renamed", true)]);
        await t.page.load();
        expect(t.redraw).toHaveBeenCalledTimes(2);
    });

    test("no connection is no error", async () => {
        const t = await setup([]);
        t.sync.libraries.mockRejectedValue(
            new ZotFlowError(ZotFlowErrorCode.NOT_CONNECTED, "Test", "none"),
        );
        await t.page.load();

        expect(t.summary()).toBe("Not connected");
        expect(t.log.log).not.toHaveBeenCalled();
    });

    test("refreshing asks Zotero, then shows what it said", async () => {
        const t = await setup([library(7, "Shared", true)]);

        await t.page.refresh();

        expect(t.sync.refreshAccount).toHaveBeenCalledOnce();
        expect(t.list().items).toHaveLength(1);

        t.sync.refreshAccount.mockRejectedValue(new Error("no answer"));
        await t.page.refresh();
        expect(t.notify.notify).toHaveBeenCalledWith(
            "error",
            "The libraries could not be refreshed: no answer",
        );
        expect(t.list().items).toHaveLength(1);
    });
});

describe("describeLibrary", () => {
    test("names the kind and the access", () => {
        expect(describeLibrary(library(7, "Shared", true))).toBe(
            "Group · Read and write",
        );
        expect(
            describeLibrary({
                type: "user",
                canRead: true,
                canWrite: false,
                hasNotesAccess: false,
            }),
        ).toBe("Personal · Read only · No access to notes");
    });
});
