import type { ConnectionConfig } from "connection/contracts/config";

/**
 * Which connection a config opens: the backend, the vault and the Zotero
 * user, so the database. Configs with the same identity differ only in
 * credentials, which the open connection takes in place.
 */
export function connectionIdentity(config: ConnectionConfig): string {
    return `${config.backend}:${config.appId}:${config.userID}`;
}
