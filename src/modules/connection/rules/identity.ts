import type { ConnectionConfig } from "modules/connection/contracts/config";

/**
 * Which connection a config opens: the backend, the vault and, on the Web,
 * the Zotero user; locally, the Zotero database. So the database it opens.
 * Configs with the same identity differ only in credentials (and, locally,
 * the signed-in user), which the open connection takes in place.
 */
export function connectionIdentity(config: ConnectionConfig): string {
    return config.backend === "web"
        ? `web:${config.appId}:${config.userID}`
        : `local:${config.appId}:${config.serverID}`;
}
