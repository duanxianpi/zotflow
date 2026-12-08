/**
 * The live sync tests' side in the test Obsidian's window. Bundled and put
 * there by session.mjs; everything that calls the plugin is in this file, so
 * that the type check covers it.
 *
 * The plugin is the released build, without any entry for tests. `attach`
 * reloads it and catches the worker it starts: a second Comlink proxy calls
 * the worker's facades, and the host the plugin hands to the worker is
 * replaced by one that passes everything on, network requests through `net`.
 */
import * as Comlink from "comlink";
import Dexie from "dexie";

import { installErrorTransfer } from "app/protocol/error-transfer";
import { mutateItem, ZotFlowDB } from "modules/store/worker";
import { ZotFlowError, ZotFlowErrorCode } from "common/error";
import * as edits from "../../modules/sync/fakes/local-edits";

import type {
    HostApi,
    NetHost,
    NetRequest,
    NetResponse,
} from "app/protocol/hosts";
import type { AsyncFacade, GenWiredAll } from "app/protocol/connection";
import type {
    AppWorkerEntry,
    ConnectionApi,
    RuntimeApi,
} from "app/protocol/rpc";
import type { Table } from "dexie";
import type { ConnectionInfo } from "modules/connection/protocol/rpc";
import type {
    ConflictAction,
    ConflictResolution,
} from "modules/sync/protocol/conflicts";
import type { ITaskInfo } from "modules/tasks/core/tasks";

/** The request to hold; `url` is a regular expression's source. */
interface Match {
    method?: string;
    url?: string;
}

/**
 * What happens to a held request:
 * - `pass`: it goes out, its answer comes back;
 * - `lost`: it goes out, its answer is dropped;
 * - `bad-gateway`: it goes out, a 502 comes back in place of its answer;
 * - `not-sent`: it never leaves.
 */
type Release = "pass" | "lost" | "bad-gateway" | "not-sent";

interface RequestLog {
    method: string;
    url: string;
    status?: number;
    /** `Last-Modified-Version` of the answer. */
    version?: number;
    error?: string;
}

interface Held extends Match {
    method: string;
    url: string;
    release(action: Release): void;
}

interface ObsidianWindow {
    Worker: typeof Worker;
    app: {
        plugins: {
            plugins: Record<string, unknown>;
            disablePlugin(id: string): Promise<void>;
            enablePlugin(id: string): Promise<void>;
        };
    };
    __zfLive?: LivePage;
}

const PLUGIN = "zotflow";
const win = window as unknown as ObsidianWindow;

const pause = (ms: number) =>
    new Promise<void>((done) => window.setTimeout(done, ms));

async function until<T>(
    what: string,
    read: () => T | undefined | Promise<T | undefined>,
    timeoutMs: number,
): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const value = await read();
        if (value !== undefined) return value;
        if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
        await pause(50);
    }
}

/* ------------------------------------------------------------------ */
/*  The worker's requests                                              */
/* ------------------------------------------------------------------ */

const noAnswer = (why: string) =>
    new ZotFlowError(ZotFlowErrorCode.NETWORK_ERROR, "LiveTest", why);

/** Passes requests on; records them, and can hold one. */
class Net {
    log: RequestLog[] = [];
    held: Held | undefined;
    private match: Match | undefined;

    /** Start a new log; hold the first request that matches. */
    record(match?: Match): void {
        this.log = [];
        this.match = match;
    }

    /** Stop holding requests; one held now fails. */
    stop(): void {
        this.match = undefined;
        this.held?.release("not-sent");
    }

    private holds(request: NetRequest): boolean {
        const { match } = this;
        return (
            match !== undefined &&
            (match.method === undefined || match.method === request.method) &&
            (match.url === undefined || new RegExp(match.url).test(request.url))
        );
    }

    async request(real: NetHost, request: NetRequest): Promise<NetResponse> {
        const entry: RequestLog = { method: request.method, url: request.url };
        this.log.push(entry);
        let action: Release = "pass";
        if (this.holds(request)) {
            this.match = undefined;
            action = await new Promise<Release>((release) => {
                this.held = { ...entry, release };
            });
            this.held = undefined;
        }
        if (action === "not-sent") {
            entry.error = "not sent";
            throw noAnswer("not sent");
        }
        let answer: NetResponse;
        try {
            answer = await real.request(request);
        } catch (error) {
            entry.error = String(error);
            throw error;
        }
        entry.status = answer.status;
        for (const [name, value] of Object.entries(answer.headers)) {
            if (name.toLowerCase() === "last-modified-version") {
                entry.version = Number(value);
            }
        }
        if (action === "lost") {
            entry.error = "answer lost";
            throw noAnswer("answer lost");
        }
        if (action === "bad-gateway") {
            entry.error = "answer replaced by a 502";
            return { status: 502, headers: {}, body: new ArrayBuffer(0) };
        }
        return answer;
    }
}

/* ------------------------------------------------------------------ */
/*  The plugin                                                         */
/* ------------------------------------------------------------------ */

/** Comlink's message for a call on the worker, as far as it is read here. */
interface CallMessage {
    path?: string[];
    argumentList?: { type: string; name?: string; value: unknown }[];
}

/** The worker's facades that the tests call. */
type Api = { runtime: AsyncFacade<RuntimeApi> } & GenWiredAll<ConnectionApi>;

interface Plugin {
    instance: unknown;
    api: Api;
}

/** Reload the plugin with the worker's host going through `net`. */
async function reloadThrough(net: Net): Promise<Plugin> {
    installErrorTransfer();
    const Original = win.Worker;
    const caught: Worker[] = [];
    let relayed = false;

    class CaughtWorker extends Original {
        constructor(url: string | URL, options?: WorkerOptions) {
            super(url, options);
            caught.push(this);
        }

        override postMessage(message: unknown, transfer?: unknown): void {
            const call = message as CallMessage;
            const host = call.argumentList?.[0];
            if (
                this === caught[0] &&
                call.path?.join(".") === "start" &&
                host
            ) {
                if (!(host.value instanceof MessagePort)) {
                    throw new Error("The host is no longer a MessagePort");
                }
                host.value = relay(host.value, net);
                transfer = [host.value];
                relayed = true;
            }
            super.postMessage(message, transfer as Transferable[]);
        }
    }

    const { plugins } = win.app;
    win.Worker = CaughtWorker;
    try {
        await plugins.disablePlugin(PLUGIN);
        await plugins.enablePlugin(PLUGIN);
        await until(
            "the plugin starts its worker",
            () => relayed || undefined,
            15_000,
        );
    } finally {
        win.Worker = Original;
    }
    const [worker] = caught;
    if (!worker) throw new Error("The plugin started no worker");
    return {
        instance: plugins.plugins[PLUGIN],
        // A call is a path on the proxy, so `api` itself is never awaited.
        api: Comlink.wrap<AppWorkerEntry>(worker).api as unknown as Api,
    };
}

/** A host that passes everything on to the plugin's; its port. */
function relay(port: MessagePort, net: Net): MessagePort {
    const real = Comlink.wrap<HostApi>(port) as unknown as HostApi;
    const { port1, port2 } = new MessageChannel();
    const host: HostApi = {
        log: { write: (...args) => real.log.write(...args) },
        events: { dispatch: (envelope) => real.events.dispatch(envelope) },
        net: {
            async request(request) {
                const answer = await net.request(real.net, request);
                return Comlink.transfer(answer, [answer.body]);
            },
        },
    };
    Comlink.expose(host, port1);
    return port2;
}

/* ------------------------------------------------------------------ */
/*  What the tests call                                                */
/* ------------------------------------------------------------------ */

const running = (task: ITaskInfo) =>
    task.status === "pending" || task.status === "running";

/** `libraryID` is the test group's everywhere. */
class LivePage {
    private constructor(
        private readonly libraryID: number,
        private readonly plugin: Plugin,
        private readonly net: Net,
        private readonly info: ConnectionInfo,
        private readonly db: ZotFlowDB,
    ) {}

    static async attach(libraryID: number): Promise<LivePage> {
        const net = new Net();
        const plugin = await reloadThrough(net);
        const { api } = plugin;
        // Opening the connection follows the plugin's start.
        let last: unknown;
        const info = await until(
            "the plugin opens its connection",
            async () => {
                try {
                    const gen = await api.runtime.gen();
                    return await api.connection.info(gen);
                } catch (error) {
                    last = error;
                    return undefined;
                }
            },
            20_000,
        ).catch(() => {
            throw new Error(
                `The test vault has no open Zotero connection: ${String(last)}`,
            );
        });
        const db = new ZotFlowDB(info.dbName);
        await db.open();
        return new LivePage(libraryID, plugin, net, info, db);
    }

    /** Back to the plugin on its own. */
    async detach(): Promise<void> {
        this.net.stop();
        this.db.close();
        const { plugins } = win.app;
        await plugins.disablePlugin(PLUGIN);
        await plugins.enablePlugin(PLUGIN);
    }

    /**
     * Fails once the plugin is reloaded under a running call: its worker is
     * gone, and the call would never end.
     */
    async call(name: string, args: unknown[]): Promise<unknown> {
        const method = (this.api as Record<string, unknown>)[name];
        if (typeof method !== "function") throw new Error(`No ${name}`);
        let timer = 0;
        const reloaded = new Promise<never>((_resolve, reject) => {
            const check = () => {
                if (win.app.plugins.plugins[PLUGIN] !== this.plugin.instance) {
                    reject(
                        new Error(
                            "ZotFlow was reloaded during the tests (a rebuild does that)",
                        ),
                    );
                }
            };
            check();
            timer = window.setInterval(check, 500);
        });
        try {
            return await Promise.race([
                (method as (...a: unknown[]) => unknown)(...args),
                reloaded,
            ]);
        } finally {
            window.clearInterval(timer);
        }
    }

    private async gen() {
        return this.plugin.api.runtime.gen();
    }

    private async tasks(): Promise<ITaskInfo[]> {
        return this.plugin.api.tasks.list(await this.gen());
    }

    /** The rows of one library, in a table whose key starts with it. */
    private own<T>(table: Table<T, [number, string]>) {
        return table
            .where(":id")
            .between(
                [this.libraryID, Dexie.minKey],
                [this.libraryID, Dexie.maxKey],
            );
    }

    private async conflicts() {
        return this.plugin.api.conflicts.list(await this.gen());
    }

    /** By name, from lib.mjs. Arguments and results are plain data. */
    readonly api = {
        info: () => this.info,
        libraries: async () => this.plugin.api.libraries.list(await this.gen()),

        /* Requests */
        record: (match?: Match) => this.net.record(match),
        stop: () => this.net.stop(),
        log: () => this.net.log,
        held: async (timeoutMs: number) => {
            const { method, url } = await until(
                "a request reaches the pause point",
                () => this.net.held,
                timeoutMs,
            );
            return { method, url };
        },
        release: (action: Release) => {
            if (!this.net.held) throw new Error("No request is held");
            this.net.held.release(action);
        },

        /* Sync */
        /** Sync the test group; the finished task. */
        sync: async (): Promise<ITaskInfo> => {
            const id = await this.plugin.api.sync.sync(
                await this.gen(),
                this.libraryID,
            );
            return until(
                "the sync ends",
                async () => {
                    const task = (await this.tasks()).find((t) => t.id === id);
                    if (!task) throw new Error(`Task ${id} is gone`);
                    return running(task) ? undefined : task;
                },
                580_000,
            );
        },
        /** Wait for tasks that a failed test left running. */
        settle: () =>
            until(
                "running tasks end",
                async () =>
                    !(await this.tasks()).some(running) ? true : undefined,
                60_000,
            ),
        conflicts: () => this.conflicts(),
        /** Resolve the conflict listed for `key`, as it is listed now. */
        resolve: async (key: string, action: ConflictResolution) => {
            const shown = (await this.conflicts()).find(
                (c) => c.libraryID === this.libraryID && c.key === key,
            );
            if (!shown) throw new Error(`No conflict for ${key}`);
            const { libraryID, kind, group } = shown;
            return this.plugin.api.conflicts.resolve(
                await this.gen(),
                { libraryID, key, kind, ...(group ? { group } : {}) },
                action,
            );
        },
        resolveAll: async (action: ConflictAction) =>
            this.plugin.api.conflicts.resolveAll(await this.gen(), action),

        /* What is stored */
        row: (key: string) => this.db.items.get([this.libraryID, key]),
        rows: () => this.own(this.db.items).toArray(),
        library: () => this.db.libraries.get(this.libraryID),
        pendingDeletes: async () =>
            (await this.own(this.db.syncDeleteLog).toArray()).map((d) => d.key),
        /** Forget the test group's content, as if it had never synced. */
        clear: () => {
            const { db } = this;
            const tables = [
                db.items,
                db.collections,
                db.syncCache,
                db.syncDeleteLog,
                db.syncConflicts,
                db.syncGroups,
                db.syncQueue,
                db.uploadJournal,
            ] as Table<unknown, [number, string]>[];
            return db.transaction("rw", [...tables, db.libraries], async () => {
                for (const table of tables) await this.own(table).delete();
                await db.libraries.update(this.libraryID, {
                    itemVersion: 0,
                    collectionVersion: 0,
                    needsFullSync: false,
                });
            });
        },

        /* Edits, as the editing services make them */
        setTags: (key: string, tags: { tag: string; type?: number }[]) =>
            edits.setTags(this.db, this.libraryID, key, tags),
        editNote: (key: string, text: string) =>
            edits.editNote(this.db, this.libraryID, key, text),
        createNote: (parentKey: string, text?: string) =>
            edits.createChildNote(this.db, this.libraryID, parentKey, text),
        deleteItems: (keys: string[]) =>
            edits.deleteItems(this.db, this.libraryID, keys),
        createHighlight: async (
            attachmentKey: string,
            key: string,
            comment: string,
        ) => {
            await edits.createHighlight(
                this.db,
                this.libraryID,
                attachmentKey,
                key,
            );
            await edits.editAnnotationComment(
                this.db,
                this.libraryID,
                key,
                comment,
            );
        },
        /** Change several of an annotation's fields in one save. */
        editAnnotation: async (
            key: string,
            fields: { annotationComment?: string; annotationColor?: string },
        ) => {
            const row = await mutateItem(
                this.db,
                this.libraryID,
                key,
                "annotation",
                (data) => {
                    Object.assign(data, fields);
                },
            );
            return row !== undefined;
        },
    };
}

export async function attach(libraryID: number): Promise<void> {
    win.__zfLive = await LivePage.attach(libraryID);
}

export async function detach(): Promise<void> {
    const page = win.__zfLive;
    delete win.__zfLive;
    await page?.detach();
}
