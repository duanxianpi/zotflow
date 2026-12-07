/** Refreshes that overlap: one at a time, and the last one is never stale. */
import { describe, test, expect } from "vitest";

import { coalesced } from "modules/sync/main/coalesced";

/** A run the test ends by hand; each answers with its number. */
function setup() {
    const ends: { resolve: () => void; reject: (e: Error) => void }[] = [];
    const call = coalesced(() => {
        const n = ends.length + 1;
        return new Promise<number>((resolve, reject) =>
            ends.push({ resolve: () => resolve(n), reject }),
        );
    });
    return { call, ends };
}

describe("coalesced", () => {
    test("calls made during a run share the one after it", async () => {
        const { call, ends } = setup();
        const first = call();
        const rest = [call(), call(), call()];
        expect(ends).toHaveLength(1);

        ends[0]!.resolve();
        expect(await first).toBe(1);
        await Promise.resolve();
        expect(ends).toHaveLength(2);
        ends[1]!.resolve();
        expect(await Promise.all(rest)).toEqual([2, 2, 2]);
        expect(ends).toHaveLength(2);
    });

    test("a call made as a run ends never overlaps the one waiting", async () => {
        const { call, ends } = setup();
        const first = call();
        const waiting = call();
        const late = first.then(() => call());

        ends[0]!.resolve();
        await first;
        await new Promise((resolve) => setTimeout(resolve));
        expect(ends.length).toBe(2);
        ends[1]!.resolve();
        await waiting;
        await new Promise((resolve) => setTimeout(resolve));
        ends[2]?.resolve();
        expect(await late).toBeGreaterThanOrEqual(2);
    });

    test("a call after everything ended runs at once", async () => {
        const { call, ends } = setup();
        const first = call();
        ends[0]!.resolve();
        await first;

        const second = call();
        expect(ends).toHaveLength(2);
        ends[1]!.resolve();
        expect(await second).toBe(2);
    });

    test("a failed run fails its callers only; the next one still runs", async () => {
        const { call, ends } = setup();
        const first = call();
        const second = call();
        ends[0]!.reject(new Error("gone"));
        await expect(first).rejects.toThrow("gone");
        await Promise.resolve();
        ends[1]!.resolve();
        expect(await second).toBe(2);
    });
});
