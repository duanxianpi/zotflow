import type { Gen } from "app/contracts/connection";
import type { ConnectionEvents } from "modules/connection/contracts/events";
import type { SyncEvents } from "modules/sync/contracts/events";
import type { TasksEvents } from "modules/tasks/contracts/events";

/**
 * Events the worker raises for the main thread (architecture decision 6).
 *
 * Each module declares its events, name and payload, in its own
 * `contracts/`, prefixed with the module (`sourceNote.noteChanged`), and its
 * map joins `AppEvents` here. Only events the main thread needs cross the
 * boundary; worker-internal ones stay in-process. Delivery is at-most-once
 * and unordered: a subscriber re-queries instead of trusting the payload as
 * the latest state.
 */
export interface AppEvents extends ConnectionEvents, SyncEvents, TasksEvents {
    /** The worker now serves connection generation `gen`. */
    "app.connectionChanged": { gen: Gen };
}

export type AppEventName = keyof AppEvents;

/**
 * One event on the wire. `gen` is the connection generation that raised it,
 * or `null` for the worker's global layer, whose events never go stale.
 */
export interface EventEnvelope<N extends AppEventName = AppEventName> {
    name: N;
    payload: AppEvents[N];
    gen: Gen | null;
}
