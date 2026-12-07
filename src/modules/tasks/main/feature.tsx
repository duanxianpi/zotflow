import React from "react";

import { Disposer } from "common/lifecycle";
import { TaskMonitor } from "modules/tasks/main/task-monitor";
import { TasksView } from "modules/tasks/main/ui/TasksView";

import type { Feature } from "app/main/context";

/** Tasks on the main thread: the Activity Center's Tasks page. */
export const tasksFeature: Feature = {
    id: "tasks",
    register(ctx) {
        const disposer = new Disposer((error) =>
            ctx.log.log("error", "Disposing failed", "Tasks", error),
        );
        const monitor = disposer.add(
            new TaskMonitor({
                events: ctx.events,
                list: () => ctx.worker.tasks.list(),
                log: ctx.log,
            }),
        );
        const cancel = (taskId: string) => {
            ctx.worker.tasks.cancel(taskId).catch((error: unknown) => {
                ctx.log.log(
                    "error",
                    "Cancelling a task failed",
                    "Tasks",
                    error,
                );
            });
        };
        disposer.add(
            ctx.activity.register({
                id: "tasks",
                order: 30,
                label: "Tasks",
                icon: "list",
                Component: () => (
                    <TasksView monitor={monitor} cancel={cancel} />
                ),
            }),
        );
        return disposer;
    },
};
