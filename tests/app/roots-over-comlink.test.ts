/**
 * Both composition roots talking over a real MessageChannel with Comlink, as
 * they do between Obsidian and the worker: generations, refusals, events and
 * ZotFlowError codes have to survive the trip.
 */
import * as Comlink from "comlink";
import { afterEach, describe, expect, it, vi } from "vitest";

import { startAppMain } from "app/main";
import { createAppWorker } from "app/worker";
import { WorkerRuntime } from "app/worker/runtime";
import { ZotFlowError, ZotFlowErrorCode } from "shared/error";
import { toDisposable } from "shared/lifecycle";

import type { Plugin } from "obsidian";
import type { HostApi } from "app/contracts/hosts";
import type { AppWorkerEntry, WorkerApi } from "app/contracts/worker-api";
import type { AppContext } from "app/main/context";
import type { Settings } from "settings/main";
import type { Disposable } from "shared/lifecycle";

interface Echo {
    hi(name: string): string;
}

const ports: MessagePort[] = [];
const running: Disposable[] = [];
afterEach(() => {
    for (const app of running.splice(0)) app.dispose();
    for (const port of ports.splice(0)) port.close();
});

function connect<T>(api: T): Comlink.Remote<T> {
    const { port1, port2 } = new MessageChannel();
    ports.push(port1, port2);
    Comlink.expose(api, port1);
    return Comlink.wrap<T>(port2);
}

/**
 * A worker entry like `createAppWorker`, with one connection facade and
 * the levers a test needs: switch the connection, raise an event for any
 * generation. The runtime's own announcements are kept off the wire, so the
 * main thread learns of a switch only from a refused call.
 */
function testEntry() {
    let runtime: WorkerRuntime<object, { echo: Echo }> | undefined;
    let host: HostApi | undefined;
    const entry = {
        async start(h: HostApi) {
            host = h;
            runtime = await WorkerRuntime.start<object, { echo: Echo }>({
                host: { log: h.log, events: { dispatch: async () => {} } },
                buildGlobal: () => ({ api: {}, dispose() {} }),
                buildConnection: (scope) => ({
                    api: { echo: { hi: (name) => `hi ${name} @${scope.gen}` } },
                    dispose() {},
                }),
                connectionFacades: ["echo"],
            });
            return { gen: runtime.gen };
        },
        async stop() {
            await runtime?.stop();
        },
        get api() {
            return runtime?.api as unknown as WorkerApi;
        },
        switchConnection: () => runtime?.switchConnection(),
        emitAt: async (gen: number, payload: number) => {
            await host?.events.dispatch({
                name: "app.connectionChanged",
                payload: { gen: payload },
                gen,
            });
        },
    };
    return entry;
}

async function startMain(
    worker: Comlink.Remote<AppWorkerEntry>,
    connectionFacades: string[] = [],
) {
    let ctx: AppContext | undefined;
    const log = { log: vi.fn() };
    const app = await startAppMain({
        plugin: { app: {} } as unknown as Plugin,
        worker,
        log,
        notify: { notify: vi.fn() },
        settings: {} as Settings,
        settingsPages: { register: vi.fn() },
        connectionFacades,
        features: [
            {
                id: "probe",
                register: (c) => {
                    ctx = c;
                    return toDisposable(() => {});
                },
            },
        ],
    });
    running.push(app);
    if (ctx === undefined) throw new Error("probe did not register");
    return { app, ctx, log };
}

/** Let Comlink messages already posted arrive. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("composition roots over Comlink", () => {
    it("starts the real worker root and answers through the runtime facade", async () => {
        const worker = connect(createAppWorker());
        const { app, ctx } = await startMain(worker);

        await expect(ctx.worker.runtime.gen()).resolves.toBe(1);

        app.dispose();
        await settle();
        const error: unknown = await ctx.worker.runtime
            .gen()
            .catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ZotFlowError);
        expect(error).toMatchObject({
            code: ZotFlowErrorCode.RUNTIME_NOT_READY,
        });
    });

    it("refuses a second start with a typed error", async () => {
        const worker = connect(createAppWorker());
        await startMain(worker);

        const error: unknown = await worker
            .start(Comlink.proxy({} as HostApi))
            .catch((e: unknown) => e);

        expect(error).toBeInstanceOf(ZotFlowError);
        expect(error).toMatchObject({
            code: ZotFlowErrorCode.RUNTIME_NOT_READY,
            context: "AppWorker",
        });
    });

    it("refuses a stale call, catches up, then calls the new layer", async () => {
        const entry = testEntry();
        const worker = connect(entry);
        const { ctx } = await startMain(worker, ["echo"]);
        const echo = (
            ctx.worker as unknown as {
                echo: { hi(name: string): Promise<string> };
            }
        ).echo;
        await expect(echo.hi("a")).resolves.toBe("hi a @1");

        await entry.switchConnection();
        const refused: unknown = await echo.hi("b").catch((e: unknown) => e);

        expect(refused).toBeInstanceOf(ZotFlowError);
        expect(refused).toMatchObject({
            code: ZotFlowErrorCode.STALE_CONNECTION,
            data: { serving: 2 },
        });
        await expect(echo.hi("c")).resolves.toBe("hi c @2");
    });

    it("delivers events of the current generation and drops older ones", async () => {
        const worker = connect(testEntry());
        const { ctx } = await startMain(worker);
        const seen: number[] = [];
        ctx.events.on("app.connectionChanged", ({ gen }) => seen.push(gen));

        await worker.emitAt(1, 101);
        await worker.emitAt(0, 100);
        await worker.emitAt(3, 103);
        await worker.emitAt(2, 102);

        expect(seen).toEqual([101, 103]);
    });
});
