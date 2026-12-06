import {
    CONNECTION_SETTINGS,
    NO_WEB_ACCOUNT,
} from "connection/contracts/settings";
import { connectionIdentity } from "connection/rules/identity";
import { errorMessage, ZotFlowError, ZotFlowErrorCode } from "shared/error";
import { webDavCredentials } from "webdav/rules/credentials";
import { SYNC_SETTINGS } from "sync/contracts/settings";
import { syncModes } from "sync/rules/modes-config";
import { WEBDAV_SETTINGS } from "webdav/contracts/settings";

import type { ConnectOutcome } from "app/contracts/connection";
import type { Logger, NoticeLink, Notifier } from "app/main/context";
import type { ConnectionInfo, WebKeyInfo } from "connection/contracts/api";
import type { ConnectionConfig } from "connection/contracts/config";
import type { WebAccount } from "connection/contracts/settings";
import type { Settings } from "settings/main";
import type { Disposable } from "shared/lifecycle";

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
    | { kind: "connecting" }
    | {
          kind: "connected";
          account: WebAccount;
          info: ConnectionInfo;
          /** The key was rejected after the connection opened (revoked). */
          keyRejected: boolean;
          /** The settings name another connection, which failed to open. */
          problem: string | null;
      }
    | { kind: "failed"; message: string };

/** What the manager needs; in the plugin, the worker and the app. */
export interface ConnectionManagerDeps {
    appId: string;
    settings: Settings;
    verifyWebKey(apiKey: string): Promise<WebKeyInfo>;
    connect(config: ConnectionConfig | null): Promise<ConnectOutcome>;
    /** The open connection's `info`. */
    info(): Promise<ConnectionInfo>;
    hashKey(apiKey: string): Promise<string>;
    log: Logger;
    notify: Notifier;
}

interface Serving {
    identity: string;
    account: WebAccount;
    info: ConnectionInfo;
}

/**
 * Keeps the worker's connection in step with the settings (architecture
 * decisions 8 and 9). The settings name a key; the account it belongs to is
 * kept on this device, so a known key opens its connection at once, even
 * offline, and is checked against Zotero afterwards. A new key is verified
 * first, and waits for the network if there is none.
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

    /** The network is back: try again what waited for it. */
    online(): void {
        if (this._status.kind === "offline") void this.schedule();
    }

    dispose(): void {
        this.disposed = true;
        this.listeners.clear();
    }

    private async reconcile(): Promise<void> {
        const { settings } = this.deps;
        const values = settings.get(CONNECTION_SETTINGS);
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

    /** Hand `config` to the worker and take in what it did. */
    private async openConfig(
        config: ConnectionConfig | null,
        account: WebAccount | null,
    ): Promise<void> {
        if (config === null || account === null) {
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
        }
        const outcome = await this.deps.connect(config);
        if (this.disposed) return;
        await this.takeOutcome(outcome, identity, account);
        this.settled = this._status;
    }

    private async takeOutcome(
        outcome: ConnectOutcome,
        identity: string,
        account: WebAccount,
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
                const message = `ZotFlow could not open the Zotero connection for ${account.username}: ${outcome.error.message}`;
                this.problem = message;
                this.deps.notify.notify(
                    "error",
                    this.serving === null
                        ? message
                        : `${message}. It stays connected as ${this.serving.account.username}.`,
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

    /** Keep this device's note of the claimed `zotflow-dev` in step. */
    private async rememberLegacyDb(info: ConnectionInfo): Promise<void> {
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
        if (this.serving === null) return;
        this.setStatus({
            kind: "connected",
            account: this.serving.account,
            info: this.serving.info,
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
