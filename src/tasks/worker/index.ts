import { TaskManager } from "tasks/worker/manager";

import type { TasksFacade } from "tasks/contracts/api";

export { BaseTask } from "tasks/worker/base";
export type { TaskLog } from "tasks/worker/base";
export { TaskManager } from "tasks/worker/manager";

/** The facade over a connection's task manager. */
export function createTasksFacade(manager: TaskManager): TasksFacade {
    return {
        list: () => manager.getTasks(),
        cancel: (taskId) => manager.cancelTask(taskId),
    };
}
