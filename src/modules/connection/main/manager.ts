import {
    CONNECTION_SETTINGS,
    NO_WEB_ACCOUNT,
} from "modules/connection/contracts/settings";
import { connectionIdentity } from "modules/connection/rules/identity";
import { errorMessage, ZotFlowError, ZotFlowErrorCode } from "common/error";
import { webDavCredentials } from "modules/webdav/rules/credentials";
import { SYNC_SETTINGS } from "modules/sync/contracts/settings";
import { syncModes } from "modules/sync/rules/modes-config";
import { WEBDAV_SETTINGS } from "modules/webdav/contracts/settings";

import type { ConnectOutcome } from "app/contracts/connection";
import type { Logger, NoticeLink, Notifier } from "app/main/context";
import type {
    LocalAuthorization,
    LocalZoteroFacts,
} from "modules/backend/contracts/local";
import type {
    ConnectionInfo,
    WebKeyInfo,
} from "modules/connection/contracts/api";
import type {
    Backend,
    ConnectionConfig,
} from "modules/connection/contracts/config";
import type {
    ConnectionSettings,
    LocalAccount,
    WebAccount,
} from "modules/connection/contracts/settings";
import type { PendingWork } from "modules/sync/contracts/api";
import type { Settings } from "modules/settings/main";
import type { Disposable } from "common/lifecycle";

const CONTEXT = "Connection";

export const KEYS_PAGE: NoticeLink = {
    text: "Zotero API keys",
    href: "https://www.zotero.org/settings/keys",
};

/** What the connection is doing, for the settings page. */
export type ConnectionStatus =
    | { kind: "noKey" }
    | { kind: "verifying" }
    /** A new key waits for the network to be verified. */
    | { kind: "offline" }
    /** Zotero did not accept the key; nothing was opened for it. */
    | { kind: "rejected" }
    /** Looking for desktop Zotero, which this device has not found yet. */
    | { kind: "searching" }
    /** Desktop Zotero was not found: not running, or its Local API off. */
    | { kind: "noZotero"; message: string }
    | { kind: "connecting" }
    | ({
          kind: "connected";
          info: ConnectionInfo;
          /** The settings name another connection, which failed to open. */
          problem: string | null;
      } & (
          | {
                backend: "web";
                account: WebAccount;
                /** The key was rejected after the connection opened (revoked). */
                keyRejected: boolean;
            }
          | { backend: "local"; zotero: LocalZoteroState }
      ))
    | { kind: "failed"; message: string };

/** Desktop Zotero, as the open Local connection last found it. */
export interface LocalZoteroState {
    /**
     * - `unchecked`: not asked yet;
     * - `answering`: it served this connection's database;
     * - `absent`: it did not answer (`problem` says why);
     * - `otherDatabase`: it now serves `other`, which "Use this Zotero" opens.
     */
    state: "unchecked" | "answering" | "absent" | "otherDatabase";
    problem: string | null;
    other: LocalZoteroFacts | null;
    /** Zotero granted ZotFlow a key for uploads. */
    canUpload: boolean;
}

/** Whether the connection may be left for another (rule Z3). */
export type LeaveCheck =
    /** `setAside`: what stays behind for when the user switches back. */
    | { allowed: true; setAside: PendingWork | null }
    /** It can still sync: the user syncs or resolves first. */
    | { allowed: false; pending: PendingWork };

/** What the manager needs; in the plugin, the worker and the app. */
export interface ConnectionManagerDeps {
    appId: string;
    /** The name Zotero's authorize dialog shows: `ZotFlow (<vault>)`. */
    appName: string;
    settings: Settings;
    verifyWebKey(apiKey: string): Promise<WebKeyInfo>;
    /** Which database desktop Zotero serves (`localZotero.probe`). */
    probeLocal(): Promise<LocalZoteroFacts>;
    /** Ask desktop Zotero to allow uploads (`localZotero.authorize`). */
    authorizeLocal(
        serverID: string,
        appName: string,
    ): Promise<LocalAuthorization>;
    connect(config: ConnectionConfig | null): Promise<ConnectOutcome>;
    /** The open connection's `info`. */
    info(): Promise<ConnectionInfo>;
    /** What waits in the open connection (`sync.pendingWork`). */
    pendingWork(): Promise<PendingWork>;
    hashKey(apiKey: string): Promise<string>;
    log: Logger;
    notify: Notifier;
}

interface Serving {
    identity: string;
    /** The Web account; `null` for desktop Zotero. */
    account: WebAccount | null;
    info: ConnectionInfo;
}

/**
 * Keeps the worker's connection in step with the settings (architecture
 * decisions 8 and 9), for either backend.
 *
 * Web: the settings name a key; the account it belongs to is kept on this
 * device, so a known key opens its connection at once, even offline, and
 * is checked against Zotero afterwards. A new key is verified first, and
 * waits for the network if there is none.
 *
 * Desktop Zotero: the database it served is kept on this device, so the
 * connection opens while Zotero is closed, and Zotero is asked afterwards.
 * The first time, Zotero is looked for first. Uploads need a key Zotero
 * grants only when the user clicks Authorize.
 *
 * Every change runs `reconcile` again; runs never overlap, and a change
 * during a run starts one more.
 */
export class ConnectionManager implements Disposable {
    private _status: ConnectionStatus = { kind: "noKey" };
    private serving: Serving | null = null;
    private keyRejected = false;
    private problem: string | null = null;
    /** Keys (by hash) checked against Zotero in this session. */
    private readonly checked = new Set<string>();
    /** Desktop Zotero databases asked after in this session. */
    private readonly checkedServers = new Set<string>();
    private zotero: Omit<LocalZoteroState, "canUpload"> = {
        state: "unchecked",
        problem: null,
        other: null,
    };
    private readonly listeners = new Set<() => void>();
    /**
     * The config last handed to the worker, as JSON: the same config is not
     * sent again, so a failed one is not retried until something changes.
     */
    private lastSent: string | null = null;
    /** The status the last config sent ended in, for when none serves. */
    private settled: ConnectionStatus | null = null;
    /** The key (by hash) the user was last told Zotero rejected. */
    private rejectedWarned: string | null = null;
    private running: Promise<void> | null = null;
    private again = false;
    private disposed = false;

    constructor(private readonly deps: ConnectionManagerDeps) {}

    get status(): ConnectionStatus {
        return this._status;
    }

    /** Call `listener` when the status changes. */
    onChange(listener: () => void): Disposable {
        this.listeners.add(listener);
        return { dispose: () => this.listeners.delete(listener) };
    }

    /** Bring the connection in line with the settings; resolves when done. */
    schedule(): Promise<void> {
        if (this.disposed) return Promise.resolve();
        if (this.running !== null) {
            this.again = true;
            return this.running;
        }
        const run = (async () => {
            do {
                this.again = false;
                try {
                    await this.reconcile();
                } catch (error) {
                    this.deps.log.log(
                        "error",
                        "Updating the Zotero connection failed",
                        CONTEXT,
                        error,
                    );
                    this.setStatus({
                        kind: "failed",
                        message: errorMessage(error),
                    });
                }
            } while (this.again && !this.disposed);
        })();
        this.running = run;
        void run.finally(() => {
            if (this.running === run) this.running = null;
        });
        return run;
    }

    /**
     * Verify a key the user entered, then save it with its account; the
     * connection follows. Rejects, saving nothing, if it cannot be verified.
     */
    async useKey(apiKey: string): Promise<WebKeyInfo> {
        const verified = await this.deps.verifyWebKey(apiKey);
        const keyHash = await this.deps.hashKey(apiKey);
        this.checked.add(keyHash);
        this.keyRejected = false;
        await this.deps.settings.update(CONNECTION_SETTINGS, {
            zoteroapikey: apiKey,
            webAccount: { ...verified, keyHash },
        });
        return verified;
    }

    /** Forget the key; the connection closes. Its database stays. */
    async removeKey(): Promise<void> {
        await this.deps.settings.update(CONNECTION_SETTINGS, {
            zoteroapikey: "",
            webAccount: NO_WEB_ACCOUNT,
        });
    }

    /**
     * Whether the open connection may be left for another (rule Z3,
     * decisions of 2026-12-05 and 2026-12-06): yes when nothing waits in it,
     * or when it cannot sync now (the work is set aside until the user
     * switches back); no when it could sync what waits.
     */
    async mayLeave(): Promise<LeaveCheck> {
        if (this.serving === null) return { allowed: true, setAside: null };
        let pending: PendingWork;
        try {
            pending = await this.deps.pendingWork();
        } catch (error) {
            // The connection cannot even answer: nothing it could sync.
            this.deps.log.log(
                "warn",
                "Could not count the connection's unsynced changes",
                CONTEXT,
                errorMessage(error),
            );
            return { allowed: true, setAside: null };
        }
        if (pending.pushCount === 0 && pending.conflictCount === 0) {
            return { allowed: true, setAside: null };
        }
        return (await this.canSync())
            ? { allowed: false, pending }
            : { allowed: true, setAside: pending };
    }

    /**
     * Connect through `backend` instead, if the open connection may be left.
     * Returns the check; the settings change only when it allows.
     */
    async useBackend(backend: Backend): Promise<LeaveCheck> {
        if (this.deps.settings.get(CONNECTION_SETTINGS).backend === backend) {
            return { allowed: true, setAside: null };
        }
        const check = await this.mayLeave();
        if (check.allowed) {
            await this.deps.settings.update(CONNECTION_SETTINGS, { backend });
        }
        return check;
    }

    /**
     * Open the database desktop Zotero now serves instead of the stored one
     * ("Use this Zotero"), if the open connection may be left. The write
     * key belonged to the other database and is dropped.
     */
    async useOtherZotero(): Promise<LeaveCheck> {
        const other = this.zotero.other;
        if (other === null) return { allowed: true, setAside: null };
        const check = await this.mayLeave();
        if (check.allowed) {
            await this.deps.settings.update(CONNECTION_SETTINGS, {
                localAccount: { ...other },
                zoterolocalkey: "",
            });
        }
        return check;
    }

    /**
     * Ask desktop Zotero to let ZotFlow upload; Zotero asks the user. Only
     * on the user's click. A key Zotero grants for good is saved; a
     * single-use one is not (decision of 2026-12-06).
     */
    async authorize(): Promise<LocalAuthorization> {
        const serverID = this.localServerID();
        if (serverID === "") {
            throw new ZotFlowError(
                ZotFlowErrorCode.CONFIG_MISSING,
                CONTEXT,
                "Desktop Zotero has not been found yet",
            );
        }
        const answer = await this.deps.authorizeLocal(
            serverID,
            this.deps.appName,
        );
        if (answer.status === "granted") {
            await this.deps.settings.update(CONNECTION_SETTINGS, {
                zoterolocalkey: answer.key,
            });
        }
        return answer;
    }

    /**
     * Desktop Zotero refused the write key (the worker's
     * `connection.writeRefused`): it is dropped, so it is not sent again.
     * The sync that met the refusal tells the user.
     */
    async writeRefused(): Promise<void> {
        const values = this.deps.settings.get(CONNECTION_SETTINGS);
        if (values.backend !== "local" || values.zoterolocalkey === "") return;
        this.deps.log.log(
            "warn",
            "Desktop Zotero refused the write key; it is dropped",
            CONTEXT,
        );
        await this.deps.settings.update(CONNECTION_SETTINGS, {
            zoterolocalkey: "",
        });
    }

    /** Ask desktop Zotero again (the settings page's "Check again"). */
    async checkZotero(): Promise<void> {
        if (this.deps.settings.get(CONNECTION_SETTINGS).backend !== "local") {
            return;
        }
        if (this.serving?.info.backend === "local") {
            await this.checkLocal(this.serving.info.serverID);
            return;
        }
        // Not found yet: the next run looks for it again.
        this.lastSent = null;
        await this.schedule();
    }

    /** The network is back: try again what waited for it. */
    online(): void {
        if (this._status.kind === "offline") void this.schedule();
    }

    dispose(): void {
        this.disposed = true;
        this.listeners.clear();
    }

    private async reconcile(): Promise<void> {
        const values = this.deps.settings.get(CONNECTION_SETTINGS);
        if (values.backend === "local") await this.reconcileLocal(values);
        else await this.reconcileWeb(values);
    }

    private async reconcileWeb(values: ConnectionSettings): Promise<void> {
        const { settings } = this.deps;
        const apiKey = values.zoteroapikey;
        if (apiKey === "") {
            await this.openConfig(null, null);
            this.setStatus({ kind: "noKey" });
            return;
        }

        const keyHash = await this.deps.hashKey(apiKey);
        let account = values.webAccount;
        if (account.userID === 0 || account.keyHash !== keyHash) {
            this.setStatus({ kind: "verifying" });
            const verified = await this.verify(apiKey, keyHash);
            if (verified === null || this.disposed) return;
            account = { ...verified, keyHash };
            this.checked.add(keyHash);
            this.keyRejected = false;
            await settings.update(CONNECTION_SETTINGS, { webAccount: account });
        }

        const config: ConnectionConfig = {
            backend: "web",
            appId: this.deps.appId,
            userID: account.userID,
            apiKey,
            legacyDb: values.legacyDbUserID === account.userID,
            webdav: webDavCredentials(settings.get(WEBDAV_SETTINGS)),
            syncModes: syncModes(settings.get(SYNC_SETTINGS).librariesConfig),
        };
        await this.openConfig(config, account);

        if (!this.checked.has(keyHash) && !this.disposed) {
            this.checked.add(keyHash);
            void this.checkKey(apiKey, keyHash, account);
        }
    }

    private async reconcileLocal(values: ConnectionSettings): Promise<void> {
        const { settings } = this.deps;
        let account: LocalAccount = values.localAccount;
        if (account.serverID === "") {
            this.setStatus({ kind: "searching" });
            const found = await this.findZotero();
            if (found === null || this.disposed) return;
            account = { serverID: found.serverID, userID: found.userID };
            this.checkedServers.add(found.serverID);
            this.zotero = { state: "answering", problem: null, other: null };
            await settings.update(CONNECTION_SETTINGS, {
                localAccount: account,
            });
        }

        const config: ConnectionConfig = {
            backend: "local",
            appId: this.deps.appId,
            serverID: account.serverID,
            userID: account.userID,
            writeKey: values.zoterolocalkey,
            webdav: webDavCredentials(settings.get(WEBDAV_SETTINGS)),
            syncModes: syncModes(settings.get(SYNC_SETTINGS).librariesConfig),
        };
        await this.openConfig(config, null);

        if (!this.checkedServers.has(account.serverID) && !this.disposed) {
            this.checkedServers.add(account.serverID);
            void this.checkLocal(account.serverID);
        }
    }

    /** Hand `config` to the worker and take in what it did. */
    private async openConfig(
        config: ConnectionConfig | null,
        account: WebAccount | null,
    ): Promise<void> {
        if (config === null) {
            this.lastSent = null;
            if (this.serving === null) return;
            await this.deps.connect(null);
            this.serving = null;
            this.problem = null;
            this.keyRejected = false;
            return;
        }
        const sent = JSON.stringify(config);
        if (sent === this.lastSent) {
            if (this.serving !== null) this.showConnected();
            else if (this.settled !== null) this.setStatus(this.settled);
            return;
        }
        this.lastSent = sent;
        const identity = connectionIdentity(config);
        if (this.serving?.identity !== identity) {
            this.setStatus({ kind: "connecting" });
            if (config.backend === "local") {
                this.zotero = {
                    state: this.checkedServers.has(config.serverID)
                        ? "answering"
                        : "unchecked",
                    problem: null,
                    other: null,
                };
            }
        }
        const outcome = await this.deps.connect(config);
        if (this.disposed) return;
        await this.takeOutcome(outcome, identity, account);
        this.settled = this._status;
    }

    private async takeOutcome(
        outcome: ConnectOutcome,
        identity: string,
        account: WebAccount | null,
    ): Promise<void> {
        switch (outcome.status) {
            case "connected":
            case "updated": {
                const info = await this.deps.info();
                this.serving = { identity, account, info };
                this.problem = null;
                await this.rememberLegacyDb(info);
                this.showConnected();
                return;
            }
            case "fellBack": {
                const message = `ZotFlow could not open the Zotero connection ${account === null ? "to desktop Zotero" : `for ${account.username}`}: ${outcome.error.message}`;
                this.problem = message;
                this.deps.notify.notify(
                    "error",
                    this.serving === null
                        ? message
                        : `${message}. It stays connected ${describeServing(this.serving)}.`,
                );
                if (this.serving !== null) {
                    this.serving = {
                        ...this.serving,
                        info: await this.deps.info(),
                    };
                }
                this.showConnected();
                return;
            }
            case "failed": {
                this.serving = null;
                this.problem = null;
                const message = `ZotFlow could not open the Zotero connection: ${outcome.error.message}`;
                this.deps.notify.notify("error", message);
                this.setStatus({ kind: "failed", message });
                return;
            }
            case "disconnected":
                this.serving = null;
                return;
        }
    }

    /** Verify a key not yet known on this device; `null` if that failed. */
    private async verify(
        apiKey: string,
        keyHash: string,
    ): Promise<WebKeyInfo | null> {
        try {
            return await this.deps.verifyWebKey(apiKey);
        } catch (error) {
            if (codeOf(error) === ZotFlowErrorCode.AUTH_INVALID) {
                this.setStatus({ kind: "rejected" });
                this.warnRejected(keyHash);
            } else if (isOffline(error)) {
                this.deps.log.log(
                    "info",
                    "The API key will be verified once Zotero answers",
                    CONTEXT,
                    errorMessage(error),
                );
                this.setStatus({ kind: "offline" });
            } else {
                throw error;
            }
            return null;
        }
    }

    /** Look for desktop Zotero the first time; `null` if it is not there. */
    private async findZotero(): Promise<LocalZoteroFacts | null> {
        try {
            return await this.deps.probeLocal();
        } catch (error) {
            if (!isZoteroAbsent(error)) throw error;
            this.deps.log.log(
                "info",
                "Desktop Zotero was not found",
                CONTEXT,
                errorMessage(error),
            );
            this.setStatus({ kind: "noZotero", message: zoteroProblem(error) });
            return null;
        }
    }

    /**
     * Check a key opened from what this device remembered: if it now
     * belongs to someone else, the settings change and the connection with
     * them; if Zotero no longer accepts it, the connection stays (its data
     * is still there) and the user is told.
     */
    private async checkKey(
        apiKey: string,
        keyHash: string,
        account: WebAccount,
    ): Promise<void> {
        let verified: WebKeyInfo;
        try {
            verified = await this.deps.verifyWebKey(apiKey);
        } catch (error) {
            if (codeOf(error) === ZotFlowErrorCode.AUTH_INVALID) {
                this.keyRejected = true;
                this.warnRejected(keyHash);
                if (this._status.kind === "connected") this.showConnected();
            } else {
                this.deps.log.log(
                    "info",
                    "Could not check the API key with Zotero",
                    CONTEXT,
                    errorMessage(error),
                );
            }
            return;
        }
        if (this.disposed) return;
        const current = this.deps.settings.get(CONNECTION_SETTINGS);
        if (current.zoteroapikey !== apiKey) return;
        if (
            verified.userID !== account.userID ||
            verified.username !== account.username
        ) {
            this.deps.log.log(
                "info",
                "The API key now belongs to another account; switching",
                CONTEXT,
                { from: account.userID, to: verified.userID },
            );
            await this.deps.settings.update(CONNECTION_SETTINGS, {
                webAccount: { ...verified, keyHash },
            });
        }
    }

    /**
     * Ask desktop Zotero which database it serves, for the open Local
     * connection to `serverID`. Another database is offered, not opened
     * (decision of 2026-12-06); a change of signed-in user is taken.
     */
    private async checkLocal(serverID: string): Promise<void> {
        let found: LocalZoteroFacts;
        try {
            found = await this.deps.probeLocal();
        } catch (error) {
            if (this.disposed) return;
            this.deps.log.log(
                "info",
                "Desktop Zotero did not answer",
                CONTEXT,
                errorMessage(error),
            );
            this.zotero = {
                state: "absent",
                problem: zoteroProblem(error),
                other: null,
            };
            this.showConnected();
            return;
        }
        if (this.disposed) return;
        if (found.serverID !== serverID) {
            this.deps.log.log(
                "info",
                "Desktop Zotero now serves another database",
                CONTEXT,
                { stored: serverID, served: found.serverID },
            );
            this.zotero = {
                state: "otherDatabase",
                problem: null,
                other: found,
            };
            this.showConnected();
            return;
        }
        this.zotero = { state: "answering", problem: null, other: null };
        const stored = this.deps.settings.get(CONNECTION_SETTINGS).localAccount;
        if (stored.serverID === serverID && stored.userID !== found.userID) {
            await this.deps.settings.update(CONNECTION_SETTINGS, {
                localAccount: { serverID, userID: found.userID },
            });
        }
        this.showConnected();
    }

    /** Whether the open connection could sync now (for rule Z3). */
    private async canSync(): Promise<boolean> {
        const values = this.deps.settings.get(CONNECTION_SETTINGS);
        const serving = this.serving;
        if (serving === null) return false;
        if (serving.info.backend === "local") {
            if (values.zoterolocalkey === "") return false;
            await this.checkLocal(serving.info.serverID);
            return this.zotero.state === "answering";
        }
        if (this.keyRejected || values.zoteroapikey === "") return false;
        try {
            await this.deps.verifyWebKey(values.zoteroapikey);
            return true;
        } catch (error) {
            if (codeOf(error) === ZotFlowErrorCode.AUTH_INVALID) {
                this.keyRejected = true;
            }
            return false;
        }
    }

    /** The desktop Zotero database the settings name, or the open one. */
    private localServerID(): string {
        if (this.serving?.info.backend === "local") {
            return this.serving.info.serverID;
        }
        return this.deps.settings.get(CONNECTION_SETTINGS).localAccount
            .serverID;
    }

    /** Keep this device's note of the claimed `zotflow-dev` in step. */
    private async rememberLegacyDb(info: ConnectionInfo): Promise<void> {
        if (info.backend !== "web") return;
        const remembered =
            this.deps.settings.get(CONNECTION_SETTINGS).legacyDbUserID;
        const next = info.legacyDb
            ? info.userID
            : remembered === info.userID
              ? 0
              : remembered;
        if (next !== remembered) {
            await this.deps.settings.update(CONNECTION_SETTINGS, {
                legacyDbUserID: next,
            });
        }
    }

    private warnRejected(keyHash: string): void {
        if (this.rejectedWarned === keyHash) return;
        this.rejectedWarned = keyHash;
        this.deps.notify.notify(
            "warning",
            "Zotero did not accept the API key. Check it in ZotFlow's settings, or create a new one:",
            KEYS_PAGE,
        );
    }

    private showConnected(): void {
        const serving = this.serving;
        if (serving === null) return;
        if (serving.account === null) {
            this.setStatus({
                kind: "connected",
                backend: "local",
                info: serving.info,
                problem: this.problem,
                zotero: {
                    ...this.zotero,
                    canUpload:
                        this.deps.settings.get(CONNECTION_SETTINGS)
                            .zoterolocalkey !== "",
                },
            });
            return;
        }
        this.setStatus({
            kind: "connected",
            backend: "web",
            account: serving.account,
            info: serving.info,
            keyRejected: this.keyRejected,
            problem: this.problem,
        });
    }

    private setStatus(status: ConnectionStatus): void {
        this._status = status;
        for (const listener of [...this.listeners]) {
            try {
                listener();
            } catch (error) {
                this.deps.log.log(
                    "error",
                    "A connection status listener failed",
                    CONTEXT,
                    error,
                );
            }
        }
    }
}

/** "as alice" or "to desktop Zotero", after "It stays connected". */
function describeServing(serving: Serving): string {
    return serving.account === null
        ? "to desktop Zotero"
        : `as ${serving.account.username}`;
}

function codeOf(error: unknown): string | undefined {
    return ZotFlowError.isZotFlowError(error) ? error.code : undefined;
}

/** No answer, or Zotero asks to wait: try again later. */
function isOffline(error: unknown): boolean {
    const code = codeOf(error);
    return (
        code === ZotFlowErrorCode.NETWORK_ERROR ||
        code === ZotFlowErrorCode.API_LIMIT
    );
}

/** Desktop Zotero is not there to answer: not running, or its API off. */
function isZoteroAbsent(error: unknown): boolean {
    const code = codeOf(error);
    return (
        code === ZotFlowErrorCode.NETWORK_ERROR ||
        code === ZotFlowErrorCode.CONFIG_MISSING
    );
}

/** What to tell the user when desktop Zotero did not answer. */
function zoteroProblem(error: unknown): string {
    return codeOf(error) === ZotFlowErrorCode.CONFIG_MISSING
        ? errorMessage(error).replace(/^[^:]*: /, "")
        : "Desktop Zotero is not running.";
}
