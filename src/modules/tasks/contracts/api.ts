import type { ITaskInfo } from "modules/tasks/contracts/tasks";

/** The connection's tasks, in the per-connection layer. */
export interface TasksFacade {
    /** Every task still in the history, oldest first. */
    list(): ITaskInfo[];
    cancel(taskId: string): void;
}
