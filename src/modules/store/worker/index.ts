/**
 * The store's worker side, as other modules' worker code imports it.
 *
 * Every function takes the connection's store (`ZotFlowDB`) as its first
 * argument: the connection layer opens it and passes it on.
 */
export { ZotFlowDB, getCombinations } from "modules/store/worker/db";
export { adoptAccountRow, putAccount } from "modules/store/worker/account";
export { claimOwner, claimStore } from "modules/store/worker/claim";
export type { ClaimOwner } from "modules/store/worker/claim";
export {
    deleteCollections,
    markSynced,
    putCollections,
    setCollectionVersion,
} from "modules/store/worker/library";
export {
    itemTreeFingerprint,
    readKey,
    transact,
} from "modules/store/worker/commit";
export type { LibraryTx } from "modules/store/worker/commit";
export { readConflicts } from "modules/store/worker/conflicts";
export type { StoredConflict } from "modules/store/worker/conflicts";
export {
    applyLocalEdit,
    createLocalItems,
    deleteLocalItems,
    mutateItem,
    mutateItems,
    newLocalItem,
} from "modules/store/worker/mutate";
export type { LocalDeleteResult, LocalEdit } from "modules/store/worker/mutate";
