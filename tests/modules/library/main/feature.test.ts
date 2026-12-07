/**
 * The library feature pushes each library's mode to the worker's global
 * layer, at registration and on every change; the connection never sees
 * them. Its settings section reads the libraries again when they change.
 */
import { describe, expect, test, vi } from "vitest";

import { GenerationTracker } from "app/main/generation";
import { EventRouter } from "app/main/event-router";
import { libraryFeature, LIBRARY_SETTINGS } from "modules/library/main";
import { toDisposable } from "common/lifecycle";

import { memorySettings } from "../../settings/main/memory-settings";

import type { AppContext } from "app/main/context";

async function setup() {
    const settings = await memorySettings([LIBRARY_SETTINGS]);
    const set = vi.fn(async () => {});
    const list = vi.fn(async () => []);
    const events = new EventRouter(new GenerationTracker(0), (_n, e) => {
        throw e;
    });
    const log = { log: vi.fn() };
    const ctx = {
        settings,
        worker: {
            syncModes: { set },
            libraries: { list },
        },
        settingsPages: {
            registerSection: vi.fn(() => toDisposable(() => {})),
            refresh: vi.fn(),
        },
        events,
        log,
        notify: { notify: vi.fn() },
    } as unknown as AppContext;
    return { settings, set, list, events, ctx };
}

describe("libraryFeature", () => {
    test("pushes the modes at registration and on every change", async () => {
        const { settings, set, ctx } = await setup();
        await settings.update(LIBRARY_SETTINGS, {
            librariesConfig: { 7: { mode: "bidirectional" } },
        });

        const registered = libraryFeature.register(ctx);
        expect(set).toHaveBeenLastCalledWith({ 7: "bidirectional" });

        await settings.update(LIBRARY_SETTINGS, {
            librariesConfig: {
                7: { mode: "readonly" },
                9: { mode: "ignored" },
            },
        });
        expect(set).toHaveBeenLastCalledWith({ 7: "readonly", 9: "ignored" });

        // An entry that cannot be read is ignored; the others keep theirs.
        await settings.update(LIBRARY_SETTINGS, {
            librariesConfig: {
                7: { mode: "sometimes" },
                9: null,
                11: { mode: "readonly" },
            } as never,
        });
        expect(set).toHaveBeenLastCalledWith({
            7: "ignored",
            9: "ignored",
            11: "readonly",
        });

        registered.dispose();
        await settings.update(LIBRARY_SETTINGS, { librariesConfig: {} });
        expect(set).toHaveBeenCalledTimes(3);
    });

    test("reads the libraries when they or the connection change", async () => {
        const { list, events, ctx } = await setup();
        const registered = libraryFeature.register(ctx);
        await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(1));

        events.dispatch({
            name: "library.changed",
            payload: { cause: "account" },
            gen: null,
        });
        await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
        events.dispatch({
            name: "app.connectionChanged",
            payload: { gen: 0 },
            gen: null,
        });
        await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(3));

        registered.dispose();
        events.dispatch({
            name: "library.changed",
            payload: { cause: "modes" },
            gen: null,
        });
        expect(list).toHaveBeenCalledTimes(3);
    });
});
