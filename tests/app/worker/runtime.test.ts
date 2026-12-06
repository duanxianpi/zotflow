import { describe, expect, it, vi } from "vitest";

import { WorkerRuntime } from "app/worker/runtime";
import { ZotFlowError, ZotFlowErrorCode } from "shared/error";

import type { HostApi } from "app/contracts/hosts";
import type { ConnectionPart, LayerScope, Part } from "app/worker/runtime";

interface Global {
    clock: { now(): number };
}
interface Connection {
    echo: { hi(name: string): string; gen(): number | null; key(): string };
}
/** `id` is the identity; `key` stands for credentials. */
interface Config {
    id: string;
    key: string;
}

function fakeHost() {
    const write = vi.fn(async () => {});
    const dispatch = vi.fn(async () => {});
    const request = vi.fn();
    const host: HostApi = {
        log: { write },
        events: { dispatch },
        net: { request },
    };
    return { host, write, dispatch };
}

const cfg = (id: string, key = "k"): Config => ({ id, key });

/** A runtime whose layers record what happens to them, in order. */
async function startRuntime(
    options: {
        failBuild?: (config: Config) => boolean;
        failUpdate?: boolean;
        failDispose?: boolean;
        noUpdate?: boolean;
    } = {},
) {
    const { host, write, dispatch } = fakeHost();
    const journal: string[] = [];
    const runtime = await WorkerRuntime.start<Global, Connection, Config>({
        host,
        fetch: vi.fn(),
        buildGlobal: (): Part<Global> => {
            journal.push("build global");
            return {
                api: { clock: { now: () => 42 } },
                dispose: () => {
                    journal.push("dispose global");
                },
            };
        },
        buildConnection: async (
            scope: LayerScope & { gen: number },
            global: Global,
            config: Config,
        ): Promise<ConnectionPart<Connection, Config>> => {
            await Promise.resolve();
            const name = `${config.id}@${scope.gen}`;
            if (options.failBuild?.(config) === true) {
                journal.push(`fail ${name}`);
                throw new ZotFlowError(
                    ZotFlowErrorCode.DB_OPEN_FAILED,
                    "Test",
                    `${name} failed`,
                );
            }
            journal.push(`build ${name} (${global.clock.now()})`);
            let key = config.key;
            const part: ConnectionPart<Connection, Config> = {
                api: {
                    echo: {
                        hi: (who) => `hi ${who} from ${name}`,
                        gen: () => scope.gen,
                        key: () => key,
                    },
                },
                dispose: () => {
                    journal.push(`dispose ${name}`);
                    if (options.failDispose === true) {
                        throw new Error("dispose failed");
                    }
                },
            };
            if (options.noUpdate !== true) {
                part.update = (next) => {
                    journal.push(`update ${name} to ${next.key}`);
                    if (options.failUpdate === true) {
                        throw new Error("update failed");
                    }
                    key = next.key;
                };
            }
            return part;
        },
        identify: (config) => config.id,
        connectionFacades: ["echo"],
    });
    return { runtime, journal, write, dispatch };
}

async function rejection(promise: Promise<unknown>): Promise<ZotFlowError> {
    const error: unknown = await promise.then(
        () => undefined,
        (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ZotFlowError);
    return error as ZotFlowError;
}

describe("WorkerRuntime", () => {
    it("starts with the global layer only, at generation 0", async () => {
        const { runtime, journal, dispatch } = await startRuntime();

        expect(journal).toEqual(["build global"]);
        expect(runtime.gen).toBe(0);
        expect(runtime.api.runtime.gen()).toBe(0);
        expect(runtime.api.clock.now()).toBe(42);
        expect(dispatch).not.toHaveBeenCalled();
        expect((await rejection(runtime.api.echo.hi(0, "a"))).code).toBe(
            ZotFlowErrorCode.NOT_CONNECTED,
        );
    });

    it("connects: builds a layer at the next generation and announces it", async () => {
        const { runtime, journal, dispatch } = await startRuntime();

        await expect(runtime.connect(cfg("a"))).resolves.toEqual({
            status: "connected",
            gen: 1,
        });

        expect(journal).toEqual(["build global", "build a@1 (42)"]);
        expect(dispatch).toHaveBeenCalledWith({
            name: "app.connectionChanged",
            payload: { gen: 1 },
            gen: 1,
        });
        await expect(runtime.api.echo.hi(1, "x")).resolves.toBe(
            "hi x from a@1",
        );
    });

    it("refuses a call for another generation and names the one it serves", async () => {
        const { runtime } = await startRuntime();
        await runtime.connect(cfg("a"));

        const error = await rejection(runtime.api.echo.hi(0, "x"));

        expect(error.code).toBe(ZotFlowErrorCode.STALE_CONNECTION);
        expect(error.data).toEqual({ serving: 1 });
    });

    it("hands new credentials of the same identity to the open layer", async () => {
        const { runtime, journal, dispatch } = await startRuntime();
        await runtime.connect(cfg("a", "k1"));
        dispatch.mockClear();

        await expect(runtime.connect(cfg("a", "k2"))).resolves.toEqual({
            status: "updated",
            gen: 1,
        });

        expect(journal.slice(1)).toEqual([
            "build a@1 (42)",
            "update a@1 to k2",
        ]);
        expect(dispatch).not.toHaveBeenCalled();
        await expect(runtime.api.echo.key(1)).resolves.toBe("k2");
    });

    it("rebuilds the layer when it cannot take the update", async () => {
        const { runtime, journal } = await startRuntime({ failUpdate: true });
        await runtime.connect(cfg("a", "k1"));

        await expect(runtime.connect(cfg("a", "k2"))).resolves.toEqual({
            status: "connected",
            gen: 2,
        });

        expect(journal.slice(2)).toEqual([
            "update a@1 to k2",
            "dispose a@1",
            "build a@2 (42)",
        ]);
        await expect(runtime.api.echo.key(2)).resolves.toBe("k2");
    });

    it("rebuilds a layer that has no update", async () => {
        const { runtime } = await startRuntime({ noUpdate: true });
        await runtime.connect(cfg("a", "k1"));

        await expect(runtime.connect(cfg("a", "k2"))).resolves.toEqual({
            status: "connected",
            gen: 2,
        });
    });

    it("disposes the previous layer before building one for another identity", async () => {
        const { runtime, journal } = await startRuntime();
        await runtime.connect(cfg("a"));

        await expect(runtime.connect(cfg("b"))).resolves.toEqual({
            status: "connected",
            gen: 2,
        });

        expect(journal.slice(1)).toEqual([
            "build a@1 (42)",
            "dispose a@1",
            "build b@2 (42)",
        ]);
        expect((await rejection(runtime.api.echo.hi(1, "x"))).code).toBe(
            ZotFlowErrorCode.STALE_CONNECTION,
        );
    });

    it("keeps the facade objects stable across connections", async () => {
        const { runtime } = await startRuntime();
        const echo = runtime.api.echo;

        await runtime.connect(cfg("a"));
        await runtime.connect(cfg("b"));

        expect(runtime.api.echo).toBe(echo);
        await expect(echo.hi(2, "x")).resolves.toBe("hi x from b@2");
    });

    it("runs connects one after another", async () => {
        const { runtime, journal } = await startRuntime();

        const outcomes = await Promise.all([
            runtime.connect(cfg("a")),
            runtime.connect(cfg("b")),
        ]);

        expect(outcomes.map((o) => o.gen)).toEqual([1, 2]);
        expect(journal.slice(1)).toEqual([
            "build a@1 (42)",
            "dispose a@1",
            "build b@2 (42)",
        ]);
    });

    it("falls back to the previous config when the new one fails", async () => {
        const { runtime, journal, write } = await startRuntime({
            failBuild: (c) => c.id === "b",
        });
        await runtime.connect(cfg("a", "k1"));

        const outcome = await runtime.connect(cfg("b"));

        expect(outcome).toEqual({
            status: "fellBack",
            gen: 3,
            error: {
                code: ZotFlowErrorCode.DB_OPEN_FAILED,
                message: "b@2 failed",
            },
        });
        expect(journal.slice(1)).toEqual([
            "build a@1 (42)",
            "dispose a@1",
            "fail b@2",
            "build a@3 (42)",
        ]);
        await expect(runtime.api.echo.key(3)).resolves.toBe("k1");
        expect(write).toHaveBeenCalledWith(
            "error",
            "Opening the connection failed",
            "WorkerRuntime",
            expect.any(ZotFlowError),
        );
    });

    it("serves nothing when the previous config fails too", async () => {
        let broken = false;
        const { runtime, dispatch } = await startRuntime({
            failBuild: (c) => c.id === "b" || broken,
        });
        await runtime.connect(cfg("a"));
        broken = true;

        const outcome = await runtime.connect(cfg("b"));

        expect(outcome).toMatchObject({ status: "failed", gen: 3 });
        expect(dispatch).toHaveBeenLastCalledWith({
            name: "app.connectionChanged",
            payload: { gen: 3 },
            gen: 3,
        });
        expect((await rejection(runtime.api.echo.hi(3, "x"))).code).toBe(
            ZotFlowErrorCode.NOT_CONNECTED,
        );
    });

    it("serves nothing when the first config fails, and connects later", async () => {
        const { runtime } = await startRuntime({
            failBuild: (c) => c.id === "bad",
        });

        await expect(runtime.connect(cfg("bad"))).resolves.toMatchObject({
            status: "failed",
            gen: 1,
            error: { code: ZotFlowErrorCode.DB_OPEN_FAILED },
        });
        await expect(runtime.connect(cfg("a"))).resolves.toEqual({
            status: "connected",
            gen: 2,
        });
    });

    it("reports a failure that is not a ZotFlowError as UNKNOWN", async () => {
        const { host } = fakeHost();
        const runtime = await WorkerRuntime.start<object, object, Config>({
            host,
            fetch: vi.fn(),
            buildGlobal: () => ({ api: {}, dispose() {} }),
            buildConnection: () => {
                throw new Error("plain");
            },
            identify: (c) => c.id,
            connectionFacades: [],
        });

        await expect(runtime.connect(cfg("a"))).resolves.toEqual({
            status: "failed",
            gen: 1,
            error: { code: ZotFlowErrorCode.UNKNOWN, message: "plain" },
        });
    });

    it("disconnects: disposes the layer and moves the generation", async () => {
        const { runtime, journal, dispatch } = await startRuntime();
        await runtime.connect(cfg("a"));

        await expect(runtime.connect(null)).resolves.toEqual({
            status: "disconnected",
            gen: 2,
        });

        expect(journal.slice(2)).toEqual(["dispose a@1"]);
        expect(dispatch).toHaveBeenLastCalledWith({
            name: "app.connectionChanged",
            payload: { gen: 2 },
            gen: 2,
        });
        expect((await rejection(runtime.api.echo.hi(2, "x"))).code).toBe(
            ZotFlowErrorCode.NOT_CONNECTED,
        );
    });

    it("leaves the generation alone when disconnecting with nothing open", async () => {
        const { runtime, dispatch } = await startRuntime();

        await expect(runtime.connect(null)).resolves.toEqual({
            status: "disconnected",
            gen: 0,
        });
        expect(dispatch).not.toHaveBeenCalled();
    });

    it("hands each layer the host fetch", async () => {
        const { host } = fakeHost();
        const fetch = vi.fn();
        const seen: unknown[] = [];
        const runtime = await WorkerRuntime.start<object, object, Config>({
            host,
            fetch,
            buildGlobal: (scope) => {
                seen.push(scope.fetch);
                return { api: {}, dispose() {} };
            },
            buildConnection: (scope) => {
                seen.push(scope.fetch);
                return { api: {}, dispose() {} };
            },
            identify: (c) => c.id,
            connectionFacades: [],
        });
        await runtime.connect(cfg("a"));

        expect(seen).toEqual([fetch, fetch]);
    });

    it("stops the connection layer, then the global one, and refuses later calls", async () => {
        const { runtime, journal } = await startRuntime();
        await runtime.connect(cfg("a"));

        await runtime.stop();
        await runtime.stop();

        expect(journal.slice(2)).toEqual(["dispose a@1", "dispose global"]);
        expect((await rejection(runtime.api.echo.hi(1, "x"))).code).toBe(
            ZotFlowErrorCode.STALE_CONNECTION,
        );
        expect((await rejection(runtime.api.echo.hi(2, "x"))).code).toBe(
            ZotFlowErrorCode.RUNTIME_NOT_READY,
        );
        expect((await rejection(runtime.connect(cfg("a")))).code).toBe(
            ZotFlowErrorCode.RUNTIME_NOT_READY,
        );
    });

    it("logs a failed disposal and goes on", async () => {
        const { runtime, journal, write } = await startRuntime({
            failDispose: true,
        });
        await runtime.connect(cfg("a"));

        await expect(runtime.connect(cfg("b"))).resolves.toMatchObject({
            status: "connected",
        });

        expect(journal.slice(2)).toEqual(["dispose a@1", "build b@2 (42)"]);
        expect(write).toHaveBeenCalledWith(
            "error",
            "Disposing the connection layer failed",
            "WorkerRuntime",
            expect.any(Error),
        );
    });

    it("does not make a facade look like a promise", async () => {
        const { runtime } = await startRuntime();
        const echo: unknown = runtime.api.echo;

        expect((echo as { then?: unknown }).then).toBeUndefined();
        await expect(Promise.resolve(echo)).resolves.toBe(echo);
    });
});
