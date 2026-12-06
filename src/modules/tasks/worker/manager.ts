import type { BaseTask, TaskLog } from "modules/tasks/worker/base";
import type { ITaskInfo } from "modules/tasks/contracts/tasks";

/** Finished tasks kept for the Activity Center's history. */
const MAX_TASKS = 50;

/**
 * The connection's background tasks: registers them, runs them, cancels
 * them, and reports every change through `report` (the `tasks.updated`
 * event). Modules build their own tasks and hand them here.
 */
export class TaskManager {
    private tasks = new Map<string, BaseTask>();
    private activeControllers = new Map<string, AbortController>();
    /** The task running for each scope, for `startOnce`. */
    private scopes = new Map<string, string>();

    constructor(
        private readonly report: (info: ITaskInfo) => void,
        private readonly log: TaskLog,
    ) {}

    public registerTask(task: BaseTask): void {
        // History is bounded: the oldest task goes.
        if (this.tasks.size > MAX_TASKS) {
            const [oldest] = this.tasks.keys();
            if (oldest !== undefined) this.tasks.delete(oldest);
        }
        this.tasks.set(task.id, task);
        task.onUpdate = (info) => this.report(info);
        this.report(task.getInfo());
    }

    /** Register `task` and run it without waiting; returns its id. */
    public startTask(task: BaseTask): string {
        return this.run(task, () => {});
    }

    /**
     * Run the task `create` builds, unless one runs for `scope` already:
     * then that one's id is returned and nothing new starts.
     */
    public startOnce(scope: string, create: () => BaseTask): string {
        const existing = this.scopes.get(scope);
        if (existing !== undefined) {
            this.log(
                "info",
                `${scope} already in progress; reusing task ${existing}.`,
            );
            return existing;
        }
        const task = create();
        this.scopes.set(scope, task.id);
        return this.run(task, () => this.scopes.delete(scope));
    }

    public cancelTask(taskId: string): void {
        this.activeControllers.get(taskId)?.abort();
    }

    /** Cancel every running task (the connection is closing). */
    public cancelAll(): void {
        for (const controller of this.activeControllers.values())
            controller.abort();
    }

    public getTasks(): ITaskInfo[] {
        return Array.from(this.tasks.values(), (t) => t.getInfo());
    }

    private run(task: BaseTask, settled: () => void): string {
        this.registerTask(task);
        const controller = new AbortController();
        this.activeControllers.set(task.id, controller);
        // Not awaited: the task records its own outcome.
        void task.execute(controller.signal).finally(() => {
            this.activeControllers.delete(task.id);
            settled();
        });
        return task.id;
    }
}
