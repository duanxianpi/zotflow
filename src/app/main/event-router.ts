import { toDisposable } from "common/lifecycle";

import type {
    AppEventName,
    AppEvents,
    EventEnvelope,
} from "app/contracts/events";
import type { GenerationTracker } from "app/main/generation";
import type { Disposable } from "common/lifecycle";

type Handler<N extends AppEventName> = (payload: AppEvents[N]) => void;

/**
 * Hands worker events to main-thread subscribers (architecture decision 6).
 *
 * An event stamped with an older connection generation is dropped; a newer
 * one moves the tracker forward first. Global-layer events (`gen: null`)
 * always pass. A handler that throws does not stop the others.
 */
export class EventRouter {
    private readonly handlers = new Map<AppEventName, Set<Handler<never>>>();
    private closed = false;

    constructor(
        private readonly generation: GenerationTracker,
        private readonly onHandlerError: (
            name: AppEventName,
            error: unknown,
        ) => void,
    ) {}

    on<N extends AppEventName>(name: N, handler: Handler<N>): Disposable {
        let set = this.handlers.get(name);
        if (set === undefined) {
            set = new Set();
            this.handlers.set(name, set);
        }
        const entry = handler as Handler<never>;
        set.add(entry);
        return toDisposable(() => {
            this.handlers.get(name)?.delete(entry);
        });
    }

    dispatch(envelope: EventEnvelope): void {
        if (this.closed) return;
        if (envelope.gen !== null && !this.generation.adopt(envelope.gen)) {
            return;
        }
        const set = this.handlers.get(envelope.name);
        if (set === undefined) return;
        for (const handler of [...set]) {
            try {
                (handler as Handler<typeof envelope.name>)(envelope.payload);
            } catch (error) {
                this.onHandlerError(envelope.name, error);
            }
        }
    }

    /** Drop every subscription and ignore later events. */
    close(): void {
        this.closed = true;
        this.handlers.clear();
    }
}
