import { defineSlice } from "settings/rules/slice";

import type { Backend } from "connection/contracts/config";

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

export interface ConnectionSettings {
    /** How this device reaches Zotero. */
    backend: Backend;
    /** The Zotero Web API key; the key's name is 1.x's, so it carries over. */
    zoteroapikey: string;
    webAccount: WebAccount;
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

function isBackend(value: unknown): value is Backend {
    return value === "web";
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
        legacyDbUserID: { area: "device", default: 0, valid: isUserID },
    },
);
