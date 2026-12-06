/**
 * The sync feature pushes each library's mode to the worker's global
 * layer, at registration and on every change; the connection never sees
 * them.
 */
import { describe, expect, test, vi } from "vitest";

import { GenerationTracker } from "app/main/generation";
import { EventRouter } from "app/main/event-router";
import { PendingEdits } from "app/main/pending-edits";
import { syncFeature } from "modules/sync/main";
import { SYNC_SETTINGS } from "modules/sync/main/settings";
import { toDisposable } from "common/lifecycle";

import { memorySettings } from "../../settings/main/memory-settings";

import type { AppContext } from "app/main/context";

async function setup() {
    const settings = await memorySettings([SYNC_SETTINGS]);
    const set = vi.fn(async () => {});
    const log = { log: vi.fn() };
    const ctx = {
        app: {},
        plugin: { addCommand: vi.fn() },
        settings,
        worker: { syncModes: { set }, sync: {}, conflicts: {} },
        events: new EventRouter(new GenerationTracker(0), (_n, e) => {
            throw e;
        }),
        activity: { register: vi.fn(() => toDisposable(() => {})) },
        pendingEdits: new PendingEdits(log),
        log,
        notify: { notify: vi.fn() },
    } as unknown as AppContext;
    return { settings, set, ctx };
}

describe("syncFeature", () => {
    test("pushes the modes at registration and on every change", async () => {
        const { settings, set, ctx } = await setup();
        await settings.update(SYNC_SETTINGS, {
            librariesConfig: { 7: { mode: "bidirectional" } },
        });

        const registered = syncFeature.register(ctx);
        expect(set).toHaveBeenLastCalledWith({ 7: "bidirectional" });

        await settings.update(SYNC_SETTINGS, {
            librariesConfig: {
                7: { mode: "readonly" },
                9: { mode: "ignored" },
            },
        });
        expect(set).toHaveBeenLastCalledWith({ 7: "readonly", 9: "ignored" });

        registered.dispose();
        await settings.update(SYNC_SETTINGS, { librariesConfig: {} });
        expect(set).toHaveBeenCalledTimes(2);
    });
});
