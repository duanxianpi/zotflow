import { openConnectionStore } from "connection/worker/stores";
import { verifyWebKey, ZoteroWebApi } from "connection/worker/web-api";

import type { ConnectionFacade, WebKeysFacade } from "connection/contracts/api";
import type { ConnectionConfig } from "connection/contracts/config";
import type { ZotFlowDB } from "store/worker";

export { ZoteroWebApi } from "connection/worker/web-api";

/** Where the connection's worker code writes its log. */
export type ConnectionLog = (
    level: "info" | "warn",
    message: string,
    details?: Record<string, unknown>,
) => void;

/** The global facade for Web API keys. */
export function createWebKeys(): WebKeysFacade {
    return {
        async verify(apiKey) {
            const key = await verifyWebKey(apiKey);
            return { userID: key.userID, username: key.username };
        },
    };
}

/**
 * An open Zotero connection: its database and its Web API client, for the
 * other modules of the connection layer, and its facade.
 */
export interface OpenConnection {
    readonly facade: ConnectionFacade;
    readonly db: ZotFlowDB;
    readonly web: ZoteroWebApi;
    /** Take another key of the same account. */
    update(config: ConnectionConfig): void;
    /** Close the database. */
    dispose(): void;
}

/** Open the connection `config` describes: its database first. */
export async function openConnection(
    config: ConnectionConfig,
    log: ConnectionLog,
): Promise<OpenConnection> {
    const store = await openConnectionStore({
        appId: config.appId,
        userID: config.userID,
        claimedBefore: config.legacyDb,
    });
    const info = {
        userID: config.userID,
        dbName: store.dbName,
        legacyDb: store.legacyDb,
    };
    log(
        "info",
        store.claimedNow
            ? "Claimed 1.x's zotflow-dev database for this vault"
            : "Opened the connection's database",
        info,
    );
    const web = new ZoteroWebApi(config.apiKey);
    return {
        facade: { info: () => ({ ...info }) },
        db: store.db,
        web,
        update(next) {
            web.setKey(next.apiKey);
        },
        dispose() {
            store.db.close();
        },
    };
}
