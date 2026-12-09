import React, { useEffect, useRef, useState } from "react";

import { isTerminal } from "modules/tasks/main/task-monitor";
import {
    taskDuration,
    taskEnd,
    taskLine,
    taskProblems,
} from "modules/tasks/main/ui/task-text";
import { Button, IconButton } from "ui-kit/Button";
import { ObsidianIcon } from "ui-kit/ObsidianIcon";
import { Page } from "ui-kit/Page";
import { formatWhen } from "ui-kit/time";

import type { ITaskInfo } from "modules/tasks/core/tasks";
import type { TaskMonitor } from "modules/tasks/main/task-monitor";
import type { TaskEnd } from "modules/tasks/main/ui/task-text";

const END: Record<TaskEnd, { icon: string; label: string }> = {
    done: { icon: "check", label: "Done" },
    partly: { icon: "alert-triangle", label: "Partly done" },
    failed: { icon: "x", label: "Failed" },
    cancelled: { icon: "minus", label: "Cancelled" },
};

/** The connection's tasks, newest first, kept current. */
export function useTasks(monitor: TaskMonitor): ITaskInfo[] {
    const [tasks, setTasks] = useState<ITaskInfo[]>(() => monitor.getTasks());
    useEffect(() => monitor.subscribe(setTasks), [monitor]);
    return tasks;
}

const RunningTask: React.FC<{ task: ITaskInfo; onCancel: () => void }> = ({
    task,
    onCancel,
}) => {
    const { completed, total, message } = task.progress;
    // One step is no progress to measure.
    const part = total > 1 ? Math.min(completed / total, 1) : undefined;
    return (
        <div className="zotflow-tasks-running">
            <div className="zotflow-tasks-text">
                {task.displayText}
                <small>{message || "Waiting"}</small>
                <span
                    role="progressbar"
                    aria-label={task.displayText}
                    aria-valuenow={
                        part === undefined ? undefined : Math.round(part * 100)
                    }
                    className={`zotflow-tasks-progress ${part === undefined ? "is-unknown" : ""}`}
                >
                    <span style={{ width: `${(part ?? 0.3) * 100}%` }} />
                </span>
            </div>
            {task.canCancel && (
                <IconButton
                    icon="x"
                    label={`Cancel: ${task.displayText}`}
                    onClick={onCancel}
                />
            )}
        </div>
    );
};

/** Everything known about the task, for a bug report. */
const CopyDetails: React.FC<{ task: ITaskInfo }> = ({ task }) => {
    const [copied, setCopied] = useState(false);
    const timer = useRef<number>();
    useEffect(() => () => window.clearTimeout(timer.current), []);
    return (
        <Button
            onClick={() => {
                void navigator.clipboard
                    .writeText(JSON.stringify(task, null, 2))
                    .then(() => {
                        setCopied(true);
                        window.clearTimeout(timer.current);
                        timer.current = window.setTimeout(
                            () => setCopied(false),
                            2000,
                        );
                    });
            }}
        >
            {copied ? "Copied" : "Copy details"}
        </Button>
    );
};

const FinishedTask: React.FC<{
    task: ITaskInfo;
    open: boolean;
    onToggle: () => void;
}> = ({ task, open, onToggle }) => {
    const end = taskEnd(task);
    const line = taskLine(task);
    const took = taskDuration(task);
    return (
        <div className="zotflow-tasks-finished">
            <button type="button" aria-expanded={open} onClick={onToggle}>
                <span
                    className={`zotflow-tasks-end is-${end}`}
                    aria-label={END[end].label}
                >
                    <ObsidianIcon icon={END[end].icon} />
                </span>
                <span className="zotflow-tasks-text">
                    {task.displayText}
                    {line !== "" && <small>{line}</small>}
                </span>
                <small>
                    {formatWhen(task.endTime).replace(/^Today, /, "")}
                </small>
            </button>
            {open && (
                <div className="zotflow-tasks-more">
                    {taskProblems(task).map((problem, i) => (
                        <p key={i}>{problem}</p>
                    ))}
                    {took !== "" && <p>Took {took}.</p>}
                    <CopyDetails task={task} />
                </div>
            )}
        </div>
    );
};

/** The Tasks page: running tasks, and the finished ones since Obsidian started. */
export const TasksPage: React.FC<{
    monitor: TaskMonitor;
    cancel: (taskId: string) => void;
}> = ({ monitor, cancel }) => {
    const tasks = useTasks(monitor);
    const [open, setOpen] = useState<string>();
    const running = tasks.filter((task) => !isTerminal(task.status));
    const finished = tasks.filter((task) => isTerminal(task.status));
    return (
        <Page title="Tasks">
            {tasks.length === 0 && (
                <div className="zotflow-message">
                    No tasks yet. A sync shows here while it runs, and after.
                </div>
            )}
            {running.length > 0 && (
                <section className="zotflow-tasks-group">
                    <h3 className="zotflow-group-name">Running</h3>
                    <div className="zotflow-card">
                        {running.map((task) => (
                            <RunningTask
                                key={task.id}
                                task={task}
                                onCancel={() => cancel(task.id)}
                            />
                        ))}
                    </div>
                </section>
            )}
            {finished.length > 0 && (
                <section className="zotflow-tasks-group">
                    <h3 className="zotflow-group-name">Finished</h3>
                    <div className="zotflow-card">
                        {finished.map((task) => (
                            <FinishedTask
                                key={task.id}
                                task={task}
                                open={open === task.id}
                                onToggle={() =>
                                    setOpen(
                                        open === task.id ? undefined : task.id,
                                    )
                                }
                            />
                        ))}
                    </div>
                </section>
            )}
        </Page>
    );
};
