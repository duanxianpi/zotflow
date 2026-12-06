import { describe, expect, it, vi } from "vitest";

import { WorkerRuntime } from "app/worker/runtime";
import { ZotFlowError, ZotFlowErrorCode } from "shared/error";

import type { HostApi } from "app/contracts/hosts";
import type { LayerScope, Part } from "app/worker/runtime";

interface Global {
    clock: { now(): number };
}
interface Connection {
    echo: { hi(name: string): string; gen(): number | null };
}

function fakeHost() {
    const write = vi.fn(async () => {});
    const dispatch = vi.fn(async () => {});
    const host: HostApi = { log: { write }, events: { dispatch } };
    return { host, write, dispatch };
}

/** A runtime whose layers record what happens to them, in order. */
async function startRuntime(
    options: {
        failBuild?: (gen: number) => boolean;
        failDispose?: boolean;
    } = {},
) {
    const { host, write, dispatch } = fakeHost();
    const journal: string[] = [];
    let builds = 0;
    const runtime = await WorkerRuntime.start<Global, Connection>({
        host,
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
        ): Promise<Part<Connection>> => {
            builds += 1;
            await Promise.resolve();
            if (options.failBuild?.(scope.gen) === true) {
                journal.push(`fail ${scope.gen}`);
                throw new Error(`build ${scope.gen} failed`);
            }
            journal.push(`build ${scope.gen} (${global.clock.now()})`);
            return {
                api: {
                    echo: {
                        hi: (name) => `hi ${name} from ${scope.gen}`,
                        gen: () => scope.gen,
                    },
                },
                dispose: () => {
                    journal.push(`dispose ${scope.gen}`);
                    if (options.failDispose === true) {
                        throw new Error("dispose failed");
                    }
                },
            };
        },
        connectionFacades: ["echo"],
    });
    return { runtime, journal, write, dispatch, builds: () => builds };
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
    it("builds the global layer, then connection 1, and announces it", async () => {
        const { runtime, journal, dispatch } = await startRuntime();

        expect(journal).toEqual(["build global", "build 1 (42)"]);
        expect(runtime.gen).toBe(1);
        expect(runtime.api.runtime.gen()).toBe(1);
        expect(runtime.api.clock.now()).toBe(42);
        expect(dispatch).toHaveBeenCalledWith({
            name: "app.connectionChanged",
            payload: { gen: 1 },
            gen: 1,
        });
        await expect(runtime.api.echo.hi(1, "a")).resolves.toBe("hi a from 1");
    });

    it("refuses a call for another generation and names the one it serves", async () => {
        const { runtime } = await startRuntime();

        const error = await rejection(runtime.api.echo.hi(0, "a"));

        expect(error.code).toBe(ZotFlowErrorCode.STALE_CONNECTION);
        expect(error.data).toEqual({ serving: 1 });
    });

    it("disposes the previous layer before building the next", async () => {
        const { runtime, journal } = await startRuntime();

        await expect(runtime.switchConnection()).resolves.toBe(2);

        expect(journal.slice(2)).toEqual(["dispose 1", "build 2 (42)"]);
        expect((await rejection(runtime.api.echo.hi(1, "a"))).code).toBe(
            ZotFlowErrorCode.STALE_CONNECTION,
        );
        await expect(runtime.api.echo.gen(2)).resolves.toBe(2);
    });

    it("keeps the facade objects stable across switches", async () => {
        const { runtime } = await startRuntime();
        const echo = runtime.api.echo;

        await runtime.switchConnection();

        expect(runtime.api.echo).toBe(echo);
        await expect(echo.hi(2, "b")).resolves.toBe("hi b from 2");
    });

    it("runs switches one after another", async () => {
        const { runtime, journal } = await startRuntime();

        const gens = await Promise.all([
            runtime.switchConnection(),
            runtime.switchConnection(),
        ]);

        expect(gens).toEqual([2, 3]);
        expect(journal.slice(2)).toEqual([
            "dispose 1",
            "build 2 (42)",
            "dispose 2",
            "build 3 (42)",
        ]);
    });

    it("serves nothing after a failed build, until the next switch", async () => {
        const { runtime } = await startRuntime({
            failBuild: (gen) => gen === 2,
        });

        await expect(runtime.switchConnection()).rejects.toThrow(
            "build 2 failed",
        );
        expect((await rejection(runtime.api.echo.hi(2, "a"))).code).toBe(
            ZotFlowErrorCode.RUNTIME_NOT_READY,
        );

        await expect(runtime.switchConnection()).resolves.toBe(3);
        await expect(runtime.api.echo.hi(3, "a")).resolves.toBe("hi a from 3");
    });

    it("stops the global layer when the first connection cannot be built", async () => {
        const { host } = fakeHost();
        const disposeGlobal = vi.fn();

        await expect(
            WorkerRuntime.start<Global, Connection>({
                host,
                buildGlobal: () => ({
                    api: { clock: { now: () => 0 } },
                    dispose: disposeGlobal,
                }),
                buildConnection: () => {
                    throw new Error("no connection");
                },
                connectionFacades: ["echo"],
            }),
        ).rejects.toThrow("no connection");
        expect(disposeGlobal).toHaveBeenCalledTimes(1);
    });

    it("stops the connection layer, then the global one, and refuses later calls", async () => {
        const { runtime, journal } = await startRuntime();

        await runtime.stop();
        await runtime.stop();

        expect(journal.slice(2)).toEqual(["dispose 1", "dispose global"]);
        expect((await rejection(runtime.api.echo.hi(1, "a"))).code).toBe(
            ZotFlowErrorCode.STALE_CONNECTION,
        );
        expect((await rejection(runtime.switchConnection())).code).toBe(
            ZotFlowErrorCode.RUNTIME_NOT_READY,
        );
    });

    it("logs a failed disposal and goes on", async () => {
        const { runtime, journal, write } = await startRuntime({
            failDispose: true,
        });

        await expect(runtime.switchConnection()).resolves.toBe(2);

        expect(journal.slice(2)).toEqual(["dispose 1", "build 2 (42)"]);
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
