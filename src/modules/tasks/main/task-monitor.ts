import { ZotFlowError, ZotFlowErrorCode } from "common/error";

import type { AppEventName, AppEvents } from "app/protocol/events";
import type { Logger } from "app/main/context";
import type { Disposable } from "common/lifecycle";
import type { ITaskInfo, TaskStatus, TaskType } from "modules/tasks/core/tasks";

/** The part of the event router the task watchers use. */
export interface TaskEvents {
    on<N extends AppEventName>(
        name: N,
        handler: (payload: AppEvents[N]) => void,
    ): Disposable;
}

export function isTerminal(status: TaskStatus): boolean {
    return (
        status === "completed" || status === "failed" || status === "cancelled"
    );
}

/**
 * Call `handler` once when a task of `type` reaches a terminal state
 * (`tasks.updated`). A repeated report of a finished task is ignored.
 */
export function onTaskFinished(
    events: TaskEvents,
    type: TaskType,
    handler: (task: ITaskInfo) => void,
): Disposable {
    const finished = new Set<string>();
    return events.on("tasks.updated", (task) => {
        if (task.type !== type || !isTerminal(task.status)) return;
        if (finished.has(task.id)) return;
        finished.add(task.id);
        handler(task);
    });
}

export interface TaskMonitorDeps {
    events: TaskEvents;
    /** The connection's tasks (`ctx.worker.tasks.list`). */
    list: () => Promise<ITaskInfo[]>;
    log: Logger;
}

type TasksListener = (tasks: ITaskInfo[]) => void;

/**
 * The connection's tasks for the Tasks page: the worker's list, read when
 * the connection changes and kept current from `tasks.updated`.
 * `subscribe` replays the current list, so a page opened mid-sync shows it.
 */
export class TaskMonitor implements Disposable {
    private tasks = new Map<string, ITaskInfo>();
    private readonly listeners = new Set<TasksListener>();
    private readonly subscriptions: Disposable[];
    /** Updates that arrived while a reload was out; newer than its list. */
    private duringLoad: Map<string, ITaskInfo> | undefined;
    private loads = 0;

    constructor(private readonly deps: TaskMonitorDeps) {
        this.subscriptions = [
            deps.events.on("tasks.updated", (task) => this.update(task)),
            deps.events.on("app.connectionChanged", () => void this.reload()),
        ];
        void this.reload();
    }

    /** Newest first. */
    getTasks(): ITaskInfo[] {
        return [...this.tasks.values()].sort(
            (a, b) => b.createdTime - a.createdTime,
        );
    }

    subscribe(listener: TasksListener): () => void {
        this.listeners.add(listener);
        listener(this.getTasks());
        return () => {
            this.listeners.delete(listener);
        };
    }

    /** Read the worker's list again; the current connection's tasks only. */
    async reload(): Promise<void> {
        const load = ++this.loads;
        // A read already out keeps what arrived since it began.
        this.duringLoad ??= new Map();
        let listed: ITaskInfo[];
        try {
            listed = await this.deps.list();
        } catch (error) {
            // A newer read, if there is one, has its own answer.
            if (load === this.loads && !withoutConnection(error)) {
                this.deps.log.log(
                    "warn",
                    "Could not read the tasks",
                    "Tasks",
                    error,
                );
            }
            listed = [];
        }
        if (load !== this.loads) return;
        const next = new Map(listed.map((t) => [t.id, t]));
        for (const [id, task] of this.duringLoad) {
            next.set(id, newer(next.get(id), task));
        }
        this.duringLoad = undefined;
        this.tasks = next;
        this.changed();
    }

    dispose(): void {
        for (const subscription of this.subscriptions) subscription.dispose();
        this.listeners.clear();
        this.loads++;
    }

    private update(task: ITaskInfo): void {
        this.duringLoad?.set(
            task.id,
            newer(this.duringLoad.get(task.id), task),
        );
        this.tasks.set(task.id, newer(this.tasks.get(task.id), task));
        this.changed();
    }

    private changed(): void {
        const list = this.getTasks();
        for (const listener of [...this.listeners]) listener(list);
    }
}

/**
 * No connection, no tasks: so it is until the first one opens, and while one
 * replaces another. The list is read again when it has.
 */
function withoutConnection(error: unknown): boolean {
    return (
        ZotFlowError.isZotFlowError(error) &&
        (error.code === ZotFlowErrorCode.NOT_CONNECTED ||
            error.code === ZotFlowErrorCode.STALE_CONNECTION)
    );
}

/** A finished task stays finished: a late report of it running is stale. */
function newer(known: ITaskInfo | undefined, incoming: ITaskInfo): ITaskInfo {
    if (known && isTerminal(known.status) && !isTerminal(incoming.status)) {
        return known;
    }
    return incoming;
}
