import Dexie from "dexie";

import {
    chooseStore,
    isClaimOf,
    LEGACY_DB_NAME,
    localDbName,
    needsLegacyProbe,
    webDbName,
} from "modules/connection/worker/store-choice";
import { ZotFlowError, ZotFlowErrorCode } from "common/error";
import { ZotFlowDB } from "modules/store/worker";

import type {
    LegacyClaim,
    LegacyProbe,
} from "modules/connection/worker/store-choice";
import type { IDBMetaClaim } from "modules/store/shared/schema";

const CONTEXT = "ConnectionStore";

export interface StoreRequest {
    appId: string;
    userID: number;
    /** This vault remembers claiming `zotflow-dev` for this user. */
    claimedBefore: boolean;
}

export interface OpenedStore {
    db: ZotFlowDB;
    dbName: string;
    /** The database is 1.x's `zotflow-dev`, claimed by this vault. */
    legacyDb: boolean;
    /** This open wrote the claim. */
    claimedNow: boolean;
}

/**
 * Open the connection's database (src/modules/connection/worker/store-choice.ts): the
 * vault's own, or `zotflow-dev` when this vault claimed it or claims it
 * now. Opening upgrades the schema, so a claimed 1.x database is migrated
 * here.
 */
export async function openConnectionStore(
    request: StoreRequest,
    now: () => string = () => new Date().toISOString(),
): Promise<OpenedStore> {
    const { appId, userID } = request;
    const own = webDbName(appId, userID);
    try {
        const ownExists = await Dexie.exists(own);
        const legacy =
            needsLegacyProbe(request.claimedBefore, ownExists) &&
            (await Dexie.exists(LEGACY_DB_NAME))
                ? await probeLegacy()
                : null;
        const choice = chooseStore({ appId, userID, ownExists, legacy });

        if (choice === "legacy") return await open(LEGACY_DB_NAME, true);
        if (choice === "claim") {
            const db = new ZotFlowDB(LEGACY_DB_NAME);
            const claim = await claimLegacy(db, { appId, userID }, now());
            if (isClaimOf(claim, appId, userID)) {
                return {
                    db,
                    dbName: LEGACY_DB_NAME,
                    legacyDb: true,
                    claimedNow: true,
                };
            }
            // Another vault got there first.
            db.close();
        }
        return await open(own, false);
    } catch (error) {
        throw ZotFlowError.wrap(
            error,
            ZotFlowErrorCode.DB_OPEN_FAILED,
            CONTEXT,
            "Opening the database failed",
        );
    }
}

/**
 * Open a desktop Zotero connection's database: always its own (1.x had no
 * Local connection, so there is nothing to claim).
 */
export async function openLocalStore(
    appId: string,
    serverID: string,
): Promise<OpenedStore> {
    try {
        return await open(localDbName(appId, serverID), false);
    } catch (error) {
        throw ZotFlowError.wrap(
            error,
            ZotFlowErrorCode.DB_OPEN_FAILED,
            CONTEXT,
            "Opening the database failed",
        );
    }
}

async function open(name: string, legacyDb: boolean): Promise<OpenedStore> {
    const db = new ZotFlowDB(name);
    await db.open();
    return { db, dbName: name, legacyDb, claimedNow: false };
}

/**
 * Look into `zotflow-dev` without declaring a schema, so it is neither
 * created nor upgraded: which users' keys it holds and who claimed it.
 */
async function probeLegacy(): Promise<LegacyProbe> {
    const db = new Dexie(LEGACY_DB_NAME);
    try {
        await db.open();
        const tables = new Set(db.tables.map((table) => table.name));
        const keys: unknown[] = tables.has("keys")
            ? await db.table("keys").toArray()
            : [];
        const claim: unknown = tables.has("meta")
            ? await db.table("meta").get("claim")
            : undefined;
        return {
            userIDs: keys
                .map((row) => (row as { userID?: unknown }).userID)
                .filter((id): id is number => typeof id === "number"),
            claim: toClaim(claim),
        };
    } finally {
        db.close();
    }
}

/**
 * Write this vault's claim unless one is there; in one transaction, so of
 * two vaults claiming at once only one wins. Returns the claim that holds.
 */
async function claimLegacy(
    db: ZotFlowDB,
    mine: LegacyClaim,
    claimedAt: string,
): Promise<LegacyClaim> {
    return db.transaction("rw", db.meta, async () => {
        const existing = toClaim(await db.meta.get("claim"));
        if (existing !== null) return existing;
        const row: IDBMetaClaim = { key: "claim", ...mine, claimedAt };
        await db.meta.put(row);
        return mine;
    });
}

function toClaim(row: unknown): LegacyClaim | null {
    if (typeof row !== "object" || row === null) return null;
    const { appId, userID } = row as Record<string, unknown>;
    return typeof appId === "string" && typeof userID === "number"
        ? { appId, userID }
        : null;
}
