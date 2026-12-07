import {
    authorizeLocal,
    LocalBackend,
    probeLocalZotero,
    verifyWebKey,
    WebBackend,
    ZoteroWebApi,
} from "modules/backend/worker";
import {
    openConnectionStore,
    openLocalStore,
} from "modules/connection/worker/stores";
import { adoptAccountRow } from "modules/store/worker";
import { errorMessage } from "common/error";

import type { Backend, BackendLog, LocalFetch } from "modules/backend/worker";
import type {
    ConnectionFacade,
    ConnectionInfo,
    LocalZoteroFacade,
    WebKeysFacade,
} from "modules/connection/protocol/rpc";
import type { ConnectionConfig } from "modules/connection/core/config";
import type { OpenedStore } from "modules/connection/worker/stores";
import type { ZotFlowDB } from "modules/store/worker";

/** Where the connection's worker code writes its log. */
export type ConnectionLog = (
    level: "info" | "warn",
    message: string,
    details?: Record<string, unknown>,
) => void;

/** The name of the account's row, by backend (one per database). */
export const ACCOUNT_ROWS = { web: "web", local: "local" } as const;

/** The global facade for Web API keys. */
export function createWebKeys(): WebKeysFacade {
    return {
        async verify(apiKey) {
            const key = await verifyWebKey(apiKey);
            return { userID: key.userID, username: key.username };
        },
    };
}

/** The global facade for desktop Zotero, over the main thread's network. */
export function createLocalZotero(fetch: LocalFetch): LocalZoteroFacade {
    return {
        probe: () => probeLocalZotero(fetch),
        authorize: (serverID, appName) =>
            authorizeLocal(fetch, serverID, appName),
    };
}

/** What opening a connection needs besides its config. */
export interface ConnectionDeps {
    log: ConnectionLog;
    /** The backend's log. */
    backendLog: BackendLog;
    /** HTTP through the main thread, for desktop Zotero. */
    fetch: LocalFetch;
    /** Waits the Web backend's rate limits ask for. */
    sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
    /** Desktop Zotero refused the write key. */
    onWriteRefused: () => void;
}

/**
 * An open Zotero connection: its database and its backend, for the other
 * modules of the connection layer, and its facade. Only it holds the
 * credentials.
 */
export interface OpenConnection {
    readonly facade: ConnectionFacade;
    readonly db: ZotFlowDB;
    readonly backend: Backend;
    /** The name the account's row is stored under. */
    readonly accountRow: string;
    /** Take new credentials of the same connection. */
    update(config: ConnectionConfig): void;
    /** Close the database. */
    dispose(): void;
}

/** Open the connection `config` describes: its database first. */
export async function openConnection(
    config: ConnectionConfig,
    deps: ConnectionDeps,
): Promise<OpenConnection> {
    const store: OpenedStore =
        config.backend === "web"
            ? await openConnectionStore({
                  appId: config.appId,
                  userID: config.userID,
                  claimedBefore: config.legacyDb,
              })
            : await openLocalStore(config.appId, config.serverID);
    const info: ConnectionInfo = {
        backend: config.backend,
        userID: config.userID,
        serverID: config.backend === "local" ? config.serverID : "",
        dbName: store.dbName,
        legacyDb: store.legacyDb,
    };
    deps.log(
        "info",
        store.claimedNow
            ? "Claimed 1.x's zotflow-dev database for this vault"
            : "Opened the connection's database",
        { ...info },
    );
    const facade: ConnectionFacade = { info: () => ({ ...info }) };
    const dispose = () => store.db.close();

    if (config.backend === "web") {
        const web = new ZoteroWebApi(config.apiKey);
        try {
            await adoptAccountRow(
                store.db,
                ACCOUNT_ROWS.web,
                config.userID,
                config.apiKey,
            );
        } catch (error) {
            // Not needed to work: a sync stores the row anew, and the next
            // open tries again.
            deps.log("warn", "Could not rename the account's row", {
                error: errorMessage(error),
            });
        }
        return {
            facade,
            db: store.db,
            backend: new WebBackend({
                client: () => web.client,
                log: deps.backendLog,
                sleep: deps.sleep,
            }),
            accountRow: ACCOUNT_ROWS.web,
            update(next) {
                if (next.backend !== "web") return;
                web.setKey(next.apiKey);
            },
            dispose,
        };
    }

    let writeKey = config.writeKey;
    return {
        facade,
        db: store.db,
        backend: new LocalBackend({
            fetch: deps.fetch,
            serverID: config.serverID,
            apiKey: () => writeKey,
            log: deps.backendLog,
            onWriteRefused: deps.onWriteRefused,
        }),
        accountRow: ACCOUNT_ROWS.local,
        update(next) {
            if (next.backend !== "local") return;
            writeKey = next.writeKey;
            // The signed-in user changes with Zotero's settings; the sync
            // reads it from Zotero at its start.
            info.userID = next.userID;
        },
        dispose,
    };
}
