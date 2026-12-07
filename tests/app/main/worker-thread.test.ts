/** Starting the worker from its bundled source, and noticing that it failed. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { spawnWorker } from "app/main/worker-thread";

class FakeWorker extends EventTarget {
    static last: FakeWorker;
    terminate = vi.fn();
    postMessage = vi.fn();
    constructor() {
        super();
        FakeWorker.last = this;
    }
}

beforeEach(() => {
    vi.stubGlobal("Worker", FakeWorker);
});
afterEach(() => {
    vi.unstubAllGlobals();
});

describe("spawnWorker (B11)", () => {
    it("reports a script that threw while loading", async () => {
        const thread = spawnWorker("");
        FakeWorker.last.dispatchEvent(
            Object.assign(new Event("error"), { message: "boom" }),
        );
        await expect(thread.failed).rejects.toThrow("The worker failed: boom");
        thread.dispose();
        expect(FakeWorker.last.terminate).toHaveBeenCalledTimes(1);
    });

    it("reports a message that could not be read", async () => {
        const thread = spawnWorker("");
        FakeWorker.last.dispatchEvent(new Event("messageerror"));
        await expect(thread.failed).rejects.toThrow("could not be read");
        thread.dispose();
    });
});
