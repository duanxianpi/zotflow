import { describe, expect, it, vi } from "vitest";

import { EventRouter } from "app/main/event-router";
import { GenerationTracker } from "app/main/generation";

function changed(gen: number | null, payloadGen = gen ?? 0) {
    return {
        name: "app.connectionChanged" as const,
        payload: { gen: payloadGen },
        gen,
    };
}

describe("GenerationTracker", () => {
    it("only moves forward", () => {
        const tracker = new GenerationTracker(1);

        expect(tracker.adopt(3)).toBe(true);
        expect(tracker.adopt(2)).toBe(false);
        expect(tracker.adopt(3)).toBe(true);
        expect(tracker.current).toBe(3);
    });
});

describe("EventRouter", () => {
    it("drops events of an older generation and adopts newer ones", () => {
        const tracker = new GenerationTracker(2);
        const router = new EventRouter(tracker, () => {});
        const seen: number[] = [];
        router.on("app.connectionChanged", ({ gen }) => seen.push(gen));

        router.dispatch(changed(1));
        router.dispatch(changed(2));
        router.dispatch(changed(4));
        router.dispatch(changed(3));

        expect(seen).toEqual([2, 4]);
        expect(tracker.current).toBe(4);
    });

    it("always passes events of the global layer", () => {
        const tracker = new GenerationTracker(5);
        const router = new EventRouter(tracker, () => {});
        const handler = vi.fn();
        router.on("app.connectionChanged", handler);

        router.dispatch(changed(null, 9));

        expect(handler).toHaveBeenCalledWith({ gen: 9 });
        expect(tracker.current).toBe(5);
    });

    it("reports a handler that throws and still runs the others", () => {
        const onError = vi.fn();
        const router = new EventRouter(new GenerationTracker(0), onError);
        const boom = new Error("boom");
        const after = vi.fn();
        router.on("app.connectionChanged", () => {
            throw boom;
        });
        router.on("app.connectionChanged", after);

        router.dispatch(changed(1));

        expect(onError).toHaveBeenCalledWith("app.connectionChanged", boom);
        expect(after).toHaveBeenCalledTimes(1);
    });

    it("stops delivering to a disposed subscription and after close", () => {
        const router = new EventRouter(new GenerationTracker(0), () => {});
        const a = vi.fn();
        const b = vi.fn();
        const subscription = router.on("app.connectionChanged", a);
        router.on("app.connectionChanged", b);

        subscription.dispose();
        router.dispatch(changed(1));
        router.close();
        router.dispatch(changed(2));

        expect(a).not.toHaveBeenCalled();
        expect(b).toHaveBeenCalledTimes(1);
    });
});
