import { TaskManager } from "modules/tasks/worker/manager";

import type { TasksFacade } from "modules/tasks/contracts/api";

export { BaseTask } from "modules/tasks/worker/base";
export type { TaskLog } from "modules/tasks/worker/base";
export { TaskManager } from "modules/tasks/worker/manager";

/** The facade over a connection's task manager. */
export function createTasksFacade(manager: TaskManager): TasksFacade {
    return {
        list: () => manager.getTasks(),
        cancel: (taskId) => manager.cancelTask(taskId),
    };
}
