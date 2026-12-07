/**
 * Both composition roots talking over a real MessageChannel with Comlink, as
 * they do between Obsidian and the worker: generations, refusals, events and
 * ZotFlowError codes have to survive the trip.
 */
import * as Comlink from "comlink";
import { afterEach, describe, expect, it, vi } from "vitest";

import { startAppMain } from "app/main";
import { createAppWorker } from "app/worker";
import { createHostFetch } from "app/worker/fetch";
import { WorkerRuntime } from "app/worker/runtime";
import { ZotFlowError, ZotFlowErrorCode } from "common/error";
import { toDisposable } from "common/lifecycle";

import type { Plugin } from "obsidian";
import type { HostApi } from "app/protocol/hosts";
import type { AppWorkerEntry, WorkerApi } from "app/protocol/rpc";
import type { AppContext } from "app/main/context";
import type { RequestUrl } from "app/main/net-host";
import type { ConnectionConfig } from "modules/connection/core/config";
import type { Settings } from "modules/settings/main";
import type { Disposable } from "common/lifecycle";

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

/** Configs the test entry tells apart by user. */
const config = (userID: number): ConnectionConfig => ({
    backend: "web",
    appId: "vault",
    userID,
    apiKey: "key",
    legacyDb: false,
});

/**
 * A worker entry like `createAppWorker`, with one connection facade and
 * the levers a test needs: connect behind the main thread's back, raise an
 * event for any generation, fetch through the host. The runtime's own
 * announcements are kept off the wire, so the main thread learns of a
 * switch only from a refused call.
 */
function testEntry() {
    let runtime:
        WorkerRuntime<object, { echo: Echo }, ConnectionConfig> | undefined;
    let host: HostApi | undefined;
    const entry = {
        async start(h: HostApi) {
            host = h;
            runtime = await WorkerRuntime.start<
                object,
                { echo: Echo },
                ConnectionConfig
            >({
                host: {
                    log: h.log,
                    events: { dispatch: async () => {} },
                    net: h.net,
                },
                fetch: createHostFetch(h.net),
                buildGlobal: () => ({ api: {}, dispose() {} }),
                buildConnection: (scope, _global, c) => ({
                    api: {
                        echo: {
                            hi: (name) =>
                                `hi ${name} @${scope.gen} (${c.userID})`,
                        },
                    },
                    dispose() {},
                }),
                identify: (c) => String(c.userID),
                connectionFacades: ["echo"],
            });
            return { gen: runtime.gen };
        },
        async connect(c: ConnectionConfig | null) {
            if (runtime === undefined) throw new Error("not started");
            return runtime.connect(c);
        },
        async stop() {
            await runtime?.stop();
        },
        get api() {
            return runtime?.api as unknown as WorkerApi;
        },
        /** Fetch through `NetHost` and report what the worker's code sees. */
        async fetchText(url: string, init?: RequestInit) {
            if (host === undefined) throw new Error("not started");
            const response = await createHostFetch(host.net)(url, init);
            return {
                status: response.status,
                type: response.headers.get("content-type"),
                text: await response.text(),
            };
        },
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
    requestUrl: RequestUrl = vi.fn(),
) {
    let ctx: AppContext | undefined;
    const log = { log: vi.fn() };
    const app = await startAppMain({
        plugin: { app: {} } as unknown as Plugin,
        worker,
        workerFailed: new Promise<never>(() => {}),
        requestUrl,
        log,
        notify: { notify: vi.fn() },
        settings: {} as Settings,
        settingsPages: {
            register: vi.fn(),
            registerSection: vi.fn(),
            refresh: vi.fn(),
        },
        activity: { register: vi.fn(), open: vi.fn() },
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
        const worker = connect(createAppWorker({ fetch: undefined }));
        const { app, ctx } = await startMain(worker);

        await expect(ctx.worker.runtime.gen()).resolves.toBe(0);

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
        const worker = connect(createAppWorker({ fetch: undefined }));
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

    it("connects through the connector and calls the new layer at once", async () => {
        const worker = connect(testEntry());
        const { ctx } = await startMain(worker, ["echo"]);
        const echo = (
            ctx.worker as unknown as {
                echo: { hi(name: string): Promise<string> };
            }
        ).echo;
        const before: unknown = await echo.hi("a").catch((e: unknown) => e);
        expect(before).toMatchObject({ code: ZotFlowErrorCode.NOT_CONNECTED });

        await expect(ctx.connector.connect(config(7))).resolves.toEqual({
            status: "connected",
            gen: 1,
        });

        await expect(echo.hi("b")).resolves.toBe("hi b @1 (7)");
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
        await ctx.connector.connect(config(7));

        await worker.connect(config(8));
        const refused: unknown = await echo.hi("b").catch((e: unknown) => e);

        expect(refused).toBeInstanceOf(ZotFlowError);
        expect(refused).toMatchObject({
            code: ZotFlowErrorCode.STALE_CONNECTION,
            data: { serving: 2 },
        });
        await expect(echo.hi("c")).resolves.toBe("hi c @2 (8)");
    });

    it("fetches through the main thread's requestUrl", async () => {
        const requestUrl = vi.fn<RequestUrl>(async () => ({
            status: 404,
            headers: { "content-type": "text/plain" },
            arrayBuffer: new TextEncoder().encode("nope").buffer,
        }));
        const worker = connect(testEntry());
        await startMain(worker, [], requestUrl);

        const seen = await worker.fetchText("https://api.zotero.org/x", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Zotero-API-Version": "3",
            },
            body: "{}",
        });

        expect(seen).toEqual({ status: 404, type: "text/plain", text: "nope" });
        expect(requestUrl).toHaveBeenCalledWith({
            url: "https://api.zotero.org/x",
            method: "POST",
            headers: { "zotero-api-version": "3" },
            contentType: "application/json",
            body: "{}",
            throw: false,
        });
    });

    it("turns a request with no answer into a TypeError, as fetch does", async () => {
        const requestUrl = vi.fn<RequestUrl>(async () => {
            throw new Error("offline");
        });
        const worker = connect(testEntry());
        await startMain(worker, [], requestUrl);

        const error: unknown = await worker
            .fetchText("https://api.zotero.org/x")
            .catch((e: unknown) => e);

        expect(error).toBeInstanceOf(Error);
        expect(String(error)).toMatch(
            /Network request failed: .*api\.zotero\.org got no answer: offline/,
        );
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
