import { describe, expect, it, vi } from "vitest";

import { GenerationTracker } from "app/main/generation";
import { createWorkerClient } from "app/main/worker-client";
import { ZotFlowError, ZotFlowErrorCode } from "common/error";

import type * as Comlink from "comlink";
import type { WorkerApi } from "app/contracts/worker-api";

interface Echo {
    hi(name: string): Promise<string>;
}

function client(remote: Record<string, unknown>, tracker: GenerationTracker) {
    const c = createWorkerClient(
        remote as unknown as Comlink.Remote<WorkerApi>,
        tracker,
        ["echo"],
    );
    return c as unknown as typeof c & { echo: Echo };
}

describe("createWorkerClient", () => {
    it("passes global facades through", async () => {
        const runtime = { gen: vi.fn(async () => 7) };
        const c = client({ runtime }, new GenerationTracker(1));

        expect(c.runtime).toBe(runtime);
        await expect(c.runtime.gen()).resolves.toBe(7);
    });

    it("adds the current generation to a connection call", async () => {
        const hi = vi.fn(async (gen: number, name: string) => `${gen}:${name}`);
        const tracker = new GenerationTracker(3);
        const c = client({ echo: { hi } }, tracker);

        await expect(c.echo.hi("a")).resolves.toBe("3:a");
        expect(hi).toHaveBeenCalledWith(3, "a");
        expect(c.echo).toBe(c.echo);
    });

    it("catches up with the generation a refusal names", async () => {
        const tracker = new GenerationTracker(1);
        const hi = vi.fn(async (gen: number) => {
            if (gen !== 4) {
                throw new ZotFlowError(
                    ZotFlowErrorCode.STALE_CONNECTION,
                    "WorkerRuntime",
                    "stale",
                    { serving: 4 },
                );
            }
            return "ok";
        });
        const c = client({ echo: { hi } }, tracker);

        await expect(c.echo.hi("a")).rejects.toMatchObject({
            code: ZotFlowErrorCode.STALE_CONNECTION,
        });
        expect(tracker.current).toBe(4);
        await expect(c.echo.hi("a")).resolves.toBe("ok");
    });

    it("drops a result that arrives after the generation moved on", async () => {
        const tracker = new GenerationTracker(1);
        const hi = vi.fn(async () => {
            tracker.adopt(2);
            return "late";
        });
        const c = client({ echo: { hi } }, tracker);

        await expect(c.echo.hi("a")).rejects.toMatchObject({
            code: ZotFlowErrorCode.STALE_CONNECTION,
            context: "WorkerClient",
        });
    });

    it("is not thenable", async () => {
        const c = client({}, new GenerationTracker(0));
        expect((c as unknown as { then?: unknown }).then).toBeUndefined();
        expect((c.echo as unknown as { then?: unknown }).then).toBeUndefined();
        await expect(Promise.resolve(c)).resolves.toBe(c);
    });
});
