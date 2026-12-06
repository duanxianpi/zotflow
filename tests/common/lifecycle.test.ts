import { describe, expect, it, vi } from "vitest";

import { Disposer, toDisposable } from "common/lifecycle";

describe("Disposer", () => {
    it("disposes in reverse order of addition, once", () => {
        const order: string[] = [];
        const disposer = new Disposer(() => {});
        disposer.add(() => order.push("a"));
        disposer.add({ dispose: () => order.push("b") });
        disposer.add(() => order.push("c"));

        disposer.dispose();
        disposer.dispose();

        expect(order).toEqual(["c", "b", "a"]);
        expect(disposer.disposed).toBe(true);
    });

    it("keeps going when a teardown throws and reports the error", () => {
        const order: string[] = [];
        const onError = vi.fn();
        const disposer = new Disposer(onError);
        const boom = new Error("boom");
        disposer.add(() => order.push("first"));
        disposer.add(() => {
            throw boom;
        });
        disposer.add(() => order.push("last"));

        disposer.dispose();

        expect(order).toEqual(["last", "first"]);
        expect(onError).toHaveBeenCalledWith(boom);
    });

    it("runs a teardown added after disposal at once", () => {
        const disposer = new Disposer(() => {});
        disposer.dispose();
        const late = vi.fn();

        disposer.add(late);

        expect(late).toHaveBeenCalledTimes(1);
    });
});

describe("toDisposable", () => {
    it("runs its function once", () => {
        const fn = vi.fn();
        const disposable = toDisposable(fn);
        disposable.dispose();
        disposable.dispose();
        expect(fn).toHaveBeenCalledTimes(1);
    });
});
