import type { IDBMetaClaim } from "modules/store/shared/schema";
import type { ZotFlowDB } from "modules/store/worker/db";

/** Which vault's connection a claim names. */
export type ClaimOwner = Pick<IDBMetaClaim, "appId" | "userID">;

/** The owner a `meta` row names, or null when it is not a claim. */
export function claimOwner(row: unknown): ClaimOwner | null {
    if (typeof row !== "object" || row === null) return null;
    const { appId, userID } = row as Record<string, unknown>;
    return typeof appId === "string" && typeof userID === "number"
        ? { appId, userID }
        : null;
}

/**
 * Write `mine` as the database's claim unless one is there; in one
 * transaction, so of two vaults claiming at once only one wins. Returns
 * the claim that holds.
 */
export async function claimStore(
    db: ZotFlowDB,
    mine: ClaimOwner,
    claimedAt: string,
): Promise<ClaimOwner> {
    return db.transaction("rw", db.meta, async () => {
        const existing = claimOwner(await db.meta.get("claim"));
        if (existing !== null) return existing;
        const row: IDBMetaClaim = { key: "claim", ...mine, claimedAt };
        await db.meta.put(row);
        return mine;
    });
}
