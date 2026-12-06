import { defineSlice } from "modules/settings/rules/slice";

import type { Backend } from "modules/connection/contracts/config";

/**
 * The Zotero account an API key belongs to, as last verified. Kept on this
 * device so the connection opens offline (the database is named for the
 * user). `keyHash` ties it to one key: a different key is verified first.
 */
export interface WebAccount {
    /** 0 while no key has been verified. */
    userID: number;
    username: string;
    /** SHA-256 of the API key, hex; never the key itself. */
    keyHash: string;
}

/**
 * The desktop Zotero database this device's Local connection uses, as last
 * found. Kept so the connection opens while Zotero is closed.
 */
export interface LocalAccount {
    /** `""` while Zotero has not been found. */
    serverID: string;
    /** The zotero.org user Zotero was signed in as; 0 for none. */
    userID: number;
}

export interface ConnectionSettings {
    /** How this device reaches Zotero. */
    backend: Backend;
    /** The Zotero Web API key; the key's name is 1.x's, so it carries over. */
    zoteroapikey: string;
    webAccount: WebAccount;
    /** The key desktop Zotero granted for uploads ("Always Allow"). */
    zoterolocalkey: string;
    localAccount: LocalAccount;
    /**
     * The user whose connection opens 1.x's `zotflow-dev` in this vault, on
     * this device; 0 for none. Saves looking into `zotflow-dev` on every
     * start; the claim row in the database decides.
     */
    legacyDbUserID: number;
}

export const NO_WEB_ACCOUNT: WebAccount = {
    userID: 0,
    username: "",
    keyHash: "",
};

export const NO_LOCAL_ACCOUNT: LocalAccount = { serverID: "", userID: 0 };

function isBackend(value: unknown): value is Backend {
    return value === "web" || value === "local";
}

function isLocalAccount(value: unknown): value is LocalAccount {
    if (typeof value !== "object" || value === null) return false;
    const { serverID, userID } = value as Record<string, unknown>;
    return typeof serverID === "string" && isUserID(userID);
}

function isWebAccount(value: unknown): value is WebAccount {
    if (typeof value !== "object" || value === null) return false;
    const { userID, username, keyHash } = value as Record<string, unknown>;
    return (
        Number.isSafeInteger(userID) &&
        (userID as number) >= 0 &&
        typeof username === "string" &&
        typeof keyHash === "string"
    );
}

function isUserID(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) >= 0;
}

/** The connection's settings (architecture decision 9). */
export const CONNECTION_SETTINGS = defineSlice<ConnectionSettings>(
    "connection",
    {
        backend: { area: "device", default: "web", valid: isBackend },
        zoteroapikey: { area: "secret", default: "" },
        webAccount: {
            area: "device",
            default: NO_WEB_ACCOUNT,
            valid: isWebAccount,
        },
        zoterolocalkey: { area: "secret", default: "" },
        localAccount: {
            area: "device",
            default: NO_LOCAL_ACCOUNT,
            valid: isLocalAccount,
        },
        legacyDbUserID: { area: "device", default: 0, valid: isUserID },
    },
);
