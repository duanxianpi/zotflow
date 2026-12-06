import { v4 as uuidv4 } from "uuid";

import type {
    ITaskInfo,
    ITaskResult,
    TaskStatus,
    TaskType,
} from "modules/tasks/contracts/tasks";

/** Where a task writes its log. */
export type TaskLog = (
    level: "debug" | "info" | "warn" | "error",
    message: string,
    details?: Record<string, unknown>,
) => void;

/** A trackable background task (sync, downloads, batch work); each module writes its own. */
export abstract class BaseTask {
    public readonly id: string;
    public readonly type: TaskType;
    public readonly createdTime: number;

    protected status: TaskStatus = "pending";
    protected progress = { completed: 0, total: 0, message: "Pending..." };
    protected result?: ITaskResult;
    protected error?: string;
    /** The title the Activity Center shows. */
    protected displayText: string;
    /** What the task was asked to do, for its expanded details. */
    protected taskInput?: Record<string, string | number>;

    protected startTime?: number;
    protected endTime?: number;

    /** Called on every state change; the manager sets it. */
    public onUpdate?: (info: ITaskInfo) => void;

    constructor(
        type: TaskType,
        protected readonly log: TaskLog,
        id?: string,
    ) {
        this.id = id || uuidv4();
        this.type = type;
        this.createdTime = Date.now();
        this.displayText = type;
    }

    public async execute(signal: AbortSignal): Promise<void> {
        this.status = "running";
        this.startTime = Date.now();
        this.emitUpdate();

        try {
            if (signal.aborted) throw new Error("Aborted");
            await this.run(signal);
            this.status = "completed";
            this.progress.completed = this.progress.total;
            this.progress.message = "Completed";
        } catch (e: unknown) {
            const msg = e instanceof Error ? e.message : String(e);
            if (signal.aborted || msg === "Aborted") {
                this.status = "cancelled";
                this.progress.message = "Cancelled";
            } else {
                this.status = "failed";
                this.error = msg;
                this.progress.message = `Failed: ${msg}`;
            }
        } finally {
            this.endTime = Date.now();
            this.displayText = this.getTerminalDisplayText(this.status);
            this.emitUpdate();
        }
    }

    protected abstract run(signal: AbortSignal): Promise<void>;

    /**
     * The title for a finished task (completed, failed or cancelled). The
     * default appends the state; a task overrides it to give its counts.
     */
    protected getTerminalDisplayText(status: TaskStatus): string {
        if (status === "completed") return `${this.displayText} — Done`;
        if (status === "cancelled") return `${this.displayText} — Cancelled`;
        return `${this.displayText} — Failed`;
    }

    protected reportProgress(
        completed: number,
        total: number,
        message: string,
    ) {
        this.progress = { completed, total, message };
        this.emitUpdate();
    }

    private emitUpdate() {
        this.onUpdate?.(this.getInfo());
    }

    public getInfo(): ITaskInfo {
        return {
            id: this.id,
            type: this.type,
            status: this.status,
            displayText: this.displayText,
            progress: { ...this.progress },
            result: this.result,
            input: this.taskInput,
            createdTime: this.createdTime,
            startTime: this.startTime,
            endTime: this.endTime,
            error: this.error,
            canCancel: this.status === "pending" || this.status === "running",
        };
    }
}
