import type { Gen } from "app/contracts/connection";

/**
 * The newest connection generation the main thread has heard of. It only
 * grows: whatever reports a newer one (the start reply, an event, a call's
 * refusal) moves it forward, and nothing moves it back, so arrival order
 * does not matter.
 */
export class GenerationTracker {
    private _current: Gen;

    constructor(initial: Gen) {
        this._current = initial;
    }

    get current(): Gen {
        return this._current;
    }

    /** Move to `gen` if it is newer. Returns whether `gen` is the current one. */
    adopt(gen: Gen): boolean {
        if (gen > this._current) this._current = gen;
        return gen === this._current;
    }
}
