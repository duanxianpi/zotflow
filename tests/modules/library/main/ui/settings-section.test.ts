/** The libraries in the settings: each library, its access, and its mode. */
import { describe, expect, test, vi } from "vitest";

import { LIBRARY_SETTINGS } from "modules/library/main/settings";
import {
    describeLibrary,
    LibrarySettingsSection,
} from "modules/library/main/ui/settings-section";
import { ZotFlowError, ZotFlowErrorCode } from "common/error";

import { memorySettings } from "../../../settings/main/memory-settings";

import type { Setting, SettingDefinitionGroup } from "obsidian";
import type { LibrarySyncMode } from "modules/library/core/modes";
import type { LibraryInfo } from "modules/library/protocol/libraries";

function library(
    id: number,
    name: string,
    canWrite: boolean,
    defaultMode: LibrarySyncMode = canWrite ? "bidirectional" : "readonly",
): LibraryInfo {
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

async function setup(rows: LibraryInfo[]) {
    const settings = await memorySettings([LIBRARY_SETTINGS]);
    const libraries = {
        list: vi.fn(async () => rows),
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
    const section = new LibrarySettingsSection({
        libraries,
        settings,
        log,
        notify,
        redraw,
    });
    const list = () => section.build()[0] as SettingDefinitionGroup;
    /** The rows after "Refresh libraries". */
    const libraryRows = () => list().items!.slice(1);
    const dropdowns = () =>
        libraryRows().map((item) => {
            const { setting, dropdown } = fakeSetting();
            (item as unknown as { render: (s: Setting) => void }).render(
                setting,
            );
            return dropdown;
        });
    return {
        section,
        settings,
        libraries,
        notify,
        log,
        redraw,
        list,
        libraryRows,
        dropdowns,
    };
}

describe("LibrarySettingsSection", () => {
    test("a library without a stored mode shows its default, and none is stored", async () => {
        const t = await setup([
            library(7, "Shared", true),
            library(8, "Read", false),
        ]);
        await t.section.load();

        expect(t.list().items!.map((i) => i.name)).toEqual([
            "Refresh libraries",
            "Shared",
            "Read",
        ]);
        expect(t.dropdowns().map((d) => [d.value, d.options])).toEqual([
            ["bidirectional", ["bidirectional", "readonly", "ignored"]],
            ["readonly", ["readonly", "ignored"]],
        ]);
        expect(t.settings.get(LIBRARY_SETTINGS).librariesConfig).toEqual({});
    });

    test("a picked mode is stored beside the others", async () => {
        const t = await setup([library(7, "Shared", true)]);
        await t.settings.update(LIBRARY_SETTINGS, {
            librariesConfig: { 99: { mode: "readonly" } },
        });
        await t.section.load();

        t.dropdowns()[0]!.change("ignored");

        await vi.waitFor(() =>
            expect(t.settings.get(LIBRARY_SETTINGS).librariesConfig).toEqual({
                7: { mode: "ignored" },
                99: { mode: "readonly" },
            }),
        );
        expect(t.dropdowns()[0]!.value).toBe("ignored");
        expect((t.libraryRows()[0] as { desc?: string }).desc).toBe(
            "Group (no access)",
        );
    });

    test("a stored mode beyond the access shows the default, and stays stored", async () => {
        const t = await setup([library(8, "Read", false)]);
        await t.settings.update(LIBRARY_SETTINGS, {
            librariesConfig: { 8: { mode: "bidirectional" } },
        });
        await t.section.load();

        expect(t.dropdowns()[0]!.value).toBe("readonly");
        expect(t.settings.get(LIBRARY_SETTINGS).librariesConfig).toEqual({
            8: { mode: "bidirectional" },
        });
    });

    test("redraws only when what it shows changed", async () => {
        const t = await setup([library(7, "Shared", true)]);
        await t.section.load();
        expect(t.redraw).toHaveBeenCalledTimes(1);

        t.libraries.list.mockResolvedValue([
            { ...library(7, "Shared", true), mode: "ignored" },
        ]);
        await t.section.load();
        expect(t.redraw).toHaveBeenCalledTimes(1);

        t.libraries.list.mockResolvedValue([library(7, "Renamed", true)]);
        await t.section.load();
        expect(t.redraw).toHaveBeenCalledTimes(2);
    });

    test("no connection is no error", async () => {
        const t = await setup([]);
        t.libraries.list.mockRejectedValue(
            new ZotFlowError(ZotFlowErrorCode.NOT_CONNECTED, "Test", "none"),
        );
        await t.section.load();

        expect(t.list().items).toEqual([]);
        expect((t.list() as { emptyState?: string }).emptyState).toBe(
            "Connect to Zotero first.",
        );
        expect(t.log.log).not.toHaveBeenCalled();
    });

    test("libraries that cannot be read are not taken for none", async () => {
        const t = await setup([library(7, "Shared", true)]);
        t.libraries.list.mockRejectedValueOnce(new Error("disk full"));
        await t.section.load();

        const refreshRow = () => t.list().items![0] as { desc?: string };
        expect(refreshRow().desc).toBe(
            "Could not load the libraries: disk full",
        );
        expect(t.log.log).toHaveBeenCalledOnce();

        await t.section.load();
        expect(refreshRow().desc).toBeUndefined();
        expect(t.libraryRows()).toHaveLength(1);
    });

    test("a new connection starts without the old one's libraries", async () => {
        const t = await setup([library(7, "Shared", true)]);
        await t.section.load();
        t.list();

        const loading = t.section.load({ connection: true });
        expect(t.list().items).toEqual([]);
        expect((t.list() as { emptyState?: string }).emptyState).toBe(
            "Loading…",
        );
        await loading;

        // The same libraries again, but the tab was drawn without them.
        expect(t.redraw).toHaveBeenCalledTimes(2);
        expect(t.libraryRows()).toHaveLength(1);
    });

    test("without libraries, the refresh row is still there", async () => {
        const t = await setup([]);
        await t.section.load();

        expect(t.list().items).toEqual([
            expect.objectContaining({
                name: "Refresh libraries",
            }),
        ]);
    });

    test("refreshing asks Zotero, then shows what it said", async () => {
        const t = await setup([library(7, "Shared", true)]);

        await t.section.refresh();

        expect(t.libraries.refreshAccount).toHaveBeenCalledOnce();
        expect(t.libraryRows()).toHaveLength(1);

        t.libraries.refreshAccount.mockRejectedValue(new Error("no answer"));
        await t.section.refresh();
        expect(t.notify.notify).toHaveBeenCalledWith(
            "error",
            "The libraries could not be refreshed: no answer",
        );
        expect(t.libraryRows()).toHaveLength(1);
    });

    test("says when to try again while Zotero limits requests", async () => {
        const t = await setup([library(7, "Shared", true)]);
        const limited = (ms: number) =>
            new ZotFlowError(ZotFlowErrorCode.API_LIMIT, "Test", "limited", {
                retryAt: Date.now() + ms,
            });

        t.libraries.refreshAccount.mockRejectedValue(limited(30_000));
        await t.section.refresh();
        expect(t.notify.notify).toHaveBeenLastCalledWith(
            "error",
            "Zotero is busy. Try again in a minute.",
        );

        t.libraries.refreshAccount.mockRejectedValue(limited(86_400_000));
        await t.section.refresh();
        expect(t.notify.notify).toHaveBeenLastCalledWith(
            "error",
            expect.stringMatching(/^Zotero is busy\. Try again after .+\.$/),
        );
    });
});

describe("describeLibrary", () => {
    test("names the kind and what ZotFlow does there in the mode", () => {
        const group = library(7, "Shared", true);
        expect(describeLibrary(group, "bidirectional")).toBe(
            "Group (read, write)",
        );
        expect(describeLibrary(group, "readonly")).toBe("Group (read)");
        expect(describeLibrary(group, "ignored")).toBe("Group (no access)");
    });

    test("says when the account may not read notes", () => {
        const personal = { type: "user", hasNotesAccess: false } as const;
        expect(describeLibrary(personal, "readonly")).toBe(
            "Personal (read, no notes)",
        );
        expect(describeLibrary(personal, "ignored")).toBe(
            "Personal (no access)",
        );
    });
});
