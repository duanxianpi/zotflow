/**
 * Which IndexedDB database a connection opens (architecture decision 8).
 *
 * IndexedDB is shared by every vault on a device, so a database is named
 * for the vault and the connection: `zotflow-<appId>-web-<userID>`, or
 * `zotflow-<appId>-local-<serverID>` for desktop Zotero. 1.x
 * used one database, `zotflow-dev`, for every vault on the device; the
 * first vault to upgrade claims it with a row in its `meta` table and keeps
 * opening it by that name, so it keeps its synced data. Other vaults open
 * their own database and download the library again.
 */

/** 1.x's database, shared by every vault on a device. */
export const LEGACY_DB_NAME = "zotflow-dev";

/** The database of a Web API connection of one vault. */
export function webDbName(appId: string, userID: number): string {
    return `zotflow-${appId}-web-${userID}`;
}

/**
 * The database of a desktop Zotero connection of one vault: named for the
 * Zotero database, whose versions are unrelated to the Web's.
 */
export function localDbName(appId: string, serverID: string): string {
    return `zotflow-${appId}-local-${serverID}`;
}

/** Who claimed `zotflow-dev`, as its `meta` table says. */
export interface LegacyClaim {
    appId: string;
    userID: number;
}

/** What a look into `zotflow-dev` found, without opening it for writing. */
export interface LegacyProbe {
    /** The users whose API keys its `keys` table holds. */
    userIDs: readonly number[];
    /** `null` while no vault has claimed it. */
    claim: LegacyClaim | null;
}

export interface StoreFacts {
    appId: string;
    userID: number;
    /** This vault's own database exists already. */
    ownExists: boolean;
    /** `null` when `zotflow-dev` does not exist or was not looked into. */
    legacy: LegacyProbe | null;
}

/**
 * - `own`: open the vault's own database;
 * - `legacy`: open `zotflow-dev`, which this vault claimed before;
 * - `claim`: claim `zotflow-dev` (checked again as it is written), then
 *   open it.
 */
export type StoreChoice = "own" | "legacy" | "claim";

/**
 * Whether `zotflow-dev` needs a look before choosing: when this vault
 * remembers claiming it, or has no database of its own yet. A vault with
 * its own database never claims, so its later starts leave `zotflow-dev`
 * alone.
 */
export function needsLegacyProbe(
    claimedBefore: boolean,
    ownExists: boolean,
): boolean {
    return claimedBefore || !ownExists;
}

export function chooseStore(facts: StoreFacts): StoreChoice {
    const { legacy } = facts;
    if (legacy === null) return "own";
    if (legacy.claim !== null) {
        return isClaimOf(legacy.claim, facts.appId, facts.userID)
            ? "legacy"
            : "own";
    }
    return !facts.ownExists && legacy.userIDs.includes(facts.userID)
        ? "claim"
        : "own";
}

/** Whether `claim` is this vault's claim for this user. */
export function isClaimOf(
    claim: LegacyClaim,
    appId: string,
    userID: number,
): boolean {
    return claim.appId === appId && claim.userID === userID;
}
