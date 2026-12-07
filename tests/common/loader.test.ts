/** Loader: what a page reads, and why it has none. */
import { describe, expect, test, vi } from "vitest";

import { ZotFlowError, ZotFlowErrorCode } from "common/error";
import { Loader } from "common/loader";

function setup() {
    const read = vi.fn<() => Promise<string[]>>(() => Promise.resolve(["a"]));
    const onError = vi.fn();
    const loader = new Loader(read, onError);
    return { read, onError, loader };
}

const failure = (code: ZotFlowErrorCode) =>
    new ZotFlowError(code, "Test", "refused");

describe("Loader", () => {
    test("has nothing, then what was read, and says so", async () => {
        const { loader } = setup();
        const listener = vi.fn();
        loader.subscribe(listener);
        expect(loader.get()).toEqual({
            data: undefined,
            error: undefined,
            disconnected: false,
        });

        await loader.load();

        expect(loader.get().data).toEqual(["a"]);
        expect(listener).toHaveBeenCalledOnce();
    });

    test("a failed read keeps the older data beside the error", async () => {
        const { read, onError, loader } = setup();
        read.mockRejectedValueOnce(new Error("no"));
        await loader.load();
        expect(loader.get()).toMatchObject({ data: undefined, error: "no" });

        await loader.load();
        expect(loader.get()).toMatchObject({ data: ["a"], error: undefined });

        read.mockRejectedValueOnce(new Error("no"));
        await loader.load();
        expect(loader.get()).toMatchObject({ data: ["a"], error: "no" });
        expect(onError).toHaveBeenCalledTimes(2);
    });

    test("no connection is no error, and has no data", async () => {
        const { read, onError, loader } = setup();
        await loader.load();
        read.mockRejectedValueOnce(failure(ZotFlowErrorCode.NOT_CONNECTED));
        await loader.load();

        expect(loader.get()).toEqual({
            data: undefined,
            error: undefined,
            disconnected: true,
        });
        expect(onError).not.toHaveBeenCalled();
    });

    test("an answer for a replaced connection changes nothing", async () => {
        const { read, onError, loader } = setup();
        await loader.load();
        read.mockRejectedValueOnce(failure(ZotFlowErrorCode.STALE_CONNECTION));
        await loader.load();
        expect(loader.get()).toMatchObject({ data: ["a"], error: undefined });

        // Reads of the old connection that end after the reset.
        for (const end of [
            () => Promise.resolve(["old"]),
            () => Promise.reject(new Error("closed")),
        ]) {
            let go = () => {};
            read.mockImplementationOnce(async () => {
                await new Promise<void>((resolve) => (go = resolve));
                return end();
            });
            const old = loader.load();
            loader.reset();
            go();
            await old;
            expect(loader.get()).toMatchObject({
                data: undefined,
                error: undefined,
            });
        }
        expect(onError).not.toHaveBeenCalled();
    });
});
