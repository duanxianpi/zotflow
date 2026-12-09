import React from "react";

import { isTerminal } from "modules/tasks/main/task-monitor";
import { TasksPage, useTasks } from "modules/tasks/main/ui/TasksPage";

import type { ActivityPage } from "modules/activity/main";
import type { TaskMonitor } from "modules/tasks/main/task-monitor";

/** The Activity Center's Tasks page. */
export function tasksPage(
    monitor: TaskMonitor,
    cancel: (taskId: string) => void,
): ActivityPage {
    return {
        id: "tasks",
        order: 30,
        label: "Tasks",
        icon: "list-checks",
        useStatus: () => {
            const running = useTasks(monitor).filter(
                (task) => !isTerminal(task.status),
            ).length;
            return running === 0
                ? {}
                : { note: `${running} running`, short: `${running}` };
        },
        Component: () => <TasksPage monitor={monitor} cancel={cancel} />,
    };
}
