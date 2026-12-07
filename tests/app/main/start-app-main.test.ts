import { describe, expect, it, vi } from "vitest";

import { startAppMain } from "app/main";
import { toDisposable } from "common/lifecycle";

import type * as Comlink from "comlink";
import type { Plugin } from "obsidian";
import type { HostApi } from "app/protocol/hosts";
import type { AppWorkerEntry } from "app/protocol/rpc";
import type { AppContext, Feature } from "app/main/context";
import type { Settings } from "modules/settings/main";

function fakeWorker() {
    const state: { host?: HostApi } = {};
    const stop = vi.fn(async () => {});
    const worker = {
        start: vi.fn(async (host: HostApi) => {
            state.host = host;
            return { gen: 1 };
        }),
        stop,
        api: {},
    };
    return {
        worker: worker as unknown as Comlink.Remote<AppWorkerEntry>,
        state,
        stop,
    };
}

function deps(
    features: Feature[],
    workerFailed: Promise<never> = new Promise(() => {}),
) {
    const fake = fakeWorker();
    const log = { log: vi.fn() };
    const notify = { notify: vi.fn() };
    const plugin = { app: { id: "app" } } as unknown as Plugin;
    return {
        fake,
        log,
        start: () =>
            startAppMain({
                plugin,
                worker: fake.worker,
                workerFailed,
                requestUrl: vi.fn(),
                log,
                notify,
                settings: {} as Settings,
                settingsPages: {
                    register: vi.fn(),
                    registerSection: vi.fn(),
                    refresh: vi.fn(),
                },
                activity: { register: vi.fn(), open: vi.fn() },
                features,
            }),
    };
}

describe("startAppMain", () => {
    it("registers features in order and disposes them in reverse", async () => {
        const journal: string[] = [];
        const feature = (id: string): Feature => ({
            id,
            register: () => {
                journal.push(`register ${id}`);
                return toDisposable(() => journal.push(`dispose ${id}`));
            },
        });
        const { fake, start } = deps([feature("a"), feature("b")]);

        const app = await start();
        app.dispose();

        expect(journal).toEqual([
            "register a",
            "register b",
            "dispose b",
            "dispose a",
        ]);
        expect(fake.stop).toHaveBeenCalledTimes(1);
    });

    it("rejects when the worker fails or never starts (B11)", async () => {
        const register = vi.fn(() => toDisposable(() => {}));
        const never = () => new Promise<never>(() => {});

        const broken = deps(
            [{ id: "a", register }],
            Promise.reject(new Error("The worker failed: boom")),
        );
        vi.mocked(broken.fake.worker.start).mockImplementation(never);
        await expect(broken.start()).rejects.toThrow("boom");

        vi.useFakeTimers();
        try {
            const silent = deps([{ id: "a", register }]);
            vi.mocked(silent.fake.worker.start).mockImplementation(never);
            const started = silent.start();
            const rejected =
                expect(started).rejects.toThrow(/within 30 seconds/);
            await vi.advanceTimersByTimeAsync(30_000);
            await rejected;
        } finally {
            vi.useRealTimers();
        }
        expect(register).not.toHaveBeenCalled();
    });

    it("logs and skips a feature that fails to register", async () => {
        const register = vi.fn(() => toDisposable(() => {}));
        const { log, start } = deps([
            {
                id: "broken",
                register: () => {
                    throw new Error("nope");
                },
            },
            { id: "fine", register },
        ]);

        await start();

        expect(register).toHaveBeenCalledTimes(1);
        expect(log.log).toHaveBeenCalledWith(
            "error",
            "Feature broken failed to register",
            "AppMain",
            expect.any(Error),
        );
    });

    it("gives features the plugin, the worker and the event router", async () => {
        let ctx: AppContext | undefined;
        const { fake, start } = deps([
            {
                id: "probe",
                register: (c) => {
                    ctx = c;
                    return toDisposable(() => {});
                },
            },
        ]);
        const app = await start();
        const seen = vi.fn();
        ctx?.events.on("app.connectionChanged", seen);

        await fake.state.host?.events.dispatch({
            name: "app.connectionChanged",
            payload: { gen: 1 },
            gen: 1,
        });
        await fake.state.host?.log.write("info", "hello", "Worker");

        expect(ctx?.app).toEqual({ id: "app" });
        expect(seen).toHaveBeenCalledWith({ gen: 1 });

        app.dispose();
        await fake.state.host?.events.dispatch({
            name: "app.connectionChanged",
            payload: { gen: 2 },
            gen: 2,
        });
        expect(seen).toHaveBeenCalledTimes(1);
    });

    it("forwards worker log lines to the logger", async () => {
        const { fake, log, start } = deps([]);
        await start();

        await fake.state.host?.log.write("warn", "careful", "Worker", {
            n: 1,
        });

        expect(log.log).toHaveBeenCalledWith("warn", "careful", "Worker", {
            n: 1,
        });
    });
});
