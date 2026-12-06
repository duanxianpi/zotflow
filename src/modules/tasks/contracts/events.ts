import type { ITaskInfo } from "modules/tasks/contracts/tasks";

/** The tasks module's events (`AppEvents`). */
export interface TasksEvents {
    /** A task was registered or changed state; the payload is its whole state. */
    "tasks.updated": ITaskInfo;
}
