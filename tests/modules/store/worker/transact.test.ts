/**
 * `transact`: what its `LibraryTx` writes is stored together or not at all,
 * in its own library, and only while the transaction runs.
 */
import { beforeEach, describe, expect, test } from "vitest";

import {
    createLocalItems,
    mutateItem,
    readKey,
    transact,
} from "modules/store/worker";
import { createTestStore, seedItem, seedLibrary } from "../test-store";

import type { KeyState } from "modules/store/core/model";
import type { LibraryTx, ZotFlowDB } from "modules/store/worker";

const LIB = 1;
const OTHER = 2;
const ENTRY = { reason: "server-error", tries: 1, lastCheck: 0 } as const;

let db: ZotFlowDB;

beforeEach(async () => {
    db = await createTestStore();
    await seedLibrary(db, { id: LIB, itemVersion: 3 });
    await seedLibrary(db, { id: OTHER, itemVersion: 3 });
    await seedItem(db, { libraryID: LIB, key: "ITEM0001" });
    await seedItem(db, { libraryID: OTHER, key: "ITEM0001" });
});

/** Every row of the tables a transaction spans. */
async function dump() {
    const out: Record<string, unknown[]> = {};
    for (const table of db.tables) out[table.name] = await table.toArray();
    return out;
}

/** `state` with its row marked unsynced. */
function edited(state: KeyState): KeyState {
    return { ...state, row: { ...state.row!, synced: 0 } };
}

describe("all or nothing", () => {
    test("a write that fails takes back the ones before it", async () => {
        const before = await dump();
        const fail = () => {
            throw new Error("disk full");
        };
        db.libraries.hook("updating", fail);

        await expect(
            transact(db, LIB, async (tx) => {
                await tx.update("ITEM0001", () => ({}));
                await tx.enqueue({ key: "ITEM0002", ...ENTRY });
                await tx.putGroup({ id: "G", root: "G", members: ["A"] });
                await tx.advanceItemVersion(9);
            }),
        ).rejects.toThrow("disk full");

        db.libraries.hook("updating").unsubscribe(fail);
        expect(await dump()).toEqual(before);
    });

    test("so does an error of the caller's own", async () => {
        const before = await dump();
        await expect(
            transact(db, LIB, async (tx) => {
                await tx.update("ITEM0001", () => ({}));
                await tx.advanceItemVersion(9);
                throw new Error("changed my mind");
            }),
        ).rejects.toThrow("changed my mind");
        expect(await dump()).toEqual(before);
    });

    test("the cursor and the full-sync flag are one update", async () => {
        const updates: object[] = [];
        db.libraries.hook("updating", (changes) => {
            updates.push(changes);
        });
        await transact(db, LIB, (tx) => tx.requireFullSync());
        await transact(db, LIB, (tx) =>
            tx.advanceItemVersion(9, { clearFullSync: true }),
        );
        expect(updates).toEqual([
            { needsFullSync: true },
            { itemVersion: 9, needsFullSync: false },
        ]);
    });
});

describe("after the transaction", () => {
    const writes: Record<
        string,
        (tx: LibraryTx, state: KeyState) => Promise<unknown>
    > = {
        commit: (tx, state) => tx.commit("ITEM0001", state, edited(state)),
        "commit that changes nothing": (tx, state) =>
            tx.commit("ITEM0001", state, state),
        update: (tx) => tx.update("ITEM0001", edited),
        putGroup: (tx) => tx.putGroup({ id: "G", root: "G", members: ["A"] }),
        leaveGroup: (tx) => tx.leaveGroup("G", "A"),
        enqueue: (tx) => tx.enqueue({ key: "ITEM0001", ...ENTRY }),
        dequeue: (tx) => tx.dequeue("ITEM0001"),
        advanceItemVersion: (tx) => tx.advanceItemVersion(9),
        requireFullSync: (tx) => tx.requireFullSync(),
    };

    test.each(Object.entries(writes))(
        "%s fails and writes nothing, also inside another transaction",
        async (_name, write) => {
            let kept!: LibraryTx;
            let state!: KeyState;
            await transact(db, LIB, async (tx) => {
                kept = tx;
                state = await tx.read("ITEM0001");
            });
            const before = await dump();

            await expect(write(kept, state)).rejects.toThrow();
            await expect(
                transact(db, LIB, () => write(kept, state)),
            ).rejects.toThrow();
            expect(await dump()).toEqual(before);
        },
    );
});

describe("the library it is bound to", () => {
    test("a record of another library or key is refused, and nothing is written", async () => {
        const before = await dump();
        const foreign = await readKey(db, OTHER, "ITEM0001");
        await seedItem(db, { libraryID: LIB, key: "ITEM0002" });
        const otherKey = await readKey(db, LIB, "ITEM0002");
        await db.items.delete([LIB, "ITEM0002"]);

        for (const wrong of [foreign, otherKey]) {
            await expect(
                transact(db, LIB, async (tx) => {
                    await tx.advanceItemVersion(9);
                    const state = await tx.read("ITEM0001");
                    await tx.commit("ITEM0001", state, { row: wrong.row });
                }),
            ).rejects.toThrow("cannot be stored as 1/ITEM0001");
        }
        expect(await dump()).toEqual(before);
    });

    test.each(["cache", "deleteLog", "journal", "conflict"] as const)(
        "a foreign %s is refused too",
        async (part) => {
            const before = await dump();
            await expect(
                transact(db, LIB, (tx) =>
                    tx.update(
                        "ITEM0001",
                        (state) =>
                            ({
                                ...state,
                                [part]: { libraryID: OTHER, key: "ITEM0001" },
                            }),
                    ),
                ),
            ).rejects.toThrow("cannot be stored as 1/ITEM0001");
            expect(await dump()).toEqual(before);
        },
    );

    test("queue entries and groups go to its library, whatever they carry", async () => {
        const entry = { libraryID: OTHER, key: "ITEM0001", ...ENTRY };
        const group = { libraryID: OTHER, id: "G", root: "G", members: ["A"] };
        await transact(db, LIB, async (tx) => {
            await tx.enqueue(entry);
            await tx.putGroup(group);
        });
        expect(await db.syncQueue.toArray()).toEqual([
            { ...entry, libraryID: LIB },
        ]);
        expect(await db.syncGroups.toArray()).toEqual([
            { ...group, libraryID: LIB },
        ]);
    });

    test("rows made for another library cannot be created in this one", async () => {
        const row = (await db.items.get([OTHER, "ITEM0001"]))!;
        const before = await dump();
        await expect(createLocalItems(db, LIB, [row])).rejects.toThrow(
            "cannot be stored as 1/ITEM0001",
        );
        expect(await dump()).toEqual(before);
    });
});

describe("what a commit starts from", () => {
    const STALE = "was not read in this transaction since its last commit";

    test("a state read outside the transaction is refused", async () => {
        const outside = await readKey(db, LIB, "ITEM0001");
        await expect(
            transact(db, LIB, (tx) => tx.commit("ITEM0001", outside, {})),
        ).rejects.toThrow(STALE);
    });

    test("so is another key's, and one already committed over", async () => {
        await expect(
            transact(db, LIB, async (tx) => {
                const state = await tx.read("ITEM0001");
                await tx.commit("ITEM0002", state, {});
            }),
        ).rejects.toThrow(STALE);
        await expect(
            transact(db, LIB, async (tx) => {
                const state = await tx.read("ITEM0001");
                await tx.commit("ITEM0001", state, edited(state));
                await tx.commit("ITEM0001", state, {});
            }),
        ).rejects.toThrow(STALE);
        expect((await db.items.get([LIB, "ITEM0001"]))?.synced).toBe(1);
    });

    test("read again, a key can be committed again", async () => {
        await transact(db, LIB, async (tx) => {
            await tx.update("ITEM0001", edited);
            await tx.update("ITEM0001", () => ({}));
        });
        expect(await db.items.get([LIB, "ITEM0001"])).toBeUndefined();
    });
});

describe("inside another transaction", () => {
    const NESTED = "cannot start inside another";

    test("transact and the store's own operations refuse to start", async () => {
        const before = await dump();
        await expect(
            transact(db, LIB, async (tx) => {
                await tx.advanceItemVersion(9);
                await transact(db, LIB, (inner) => inner.requireFullSync());
            }),
        ).rejects.toThrow(NESTED);
        await expect(
            transact(db, LIB, async (tx) => {
                await tx.advanceItemVersion(9);
                await mutateItem(db, LIB, "ITEM0001", () => {});
            }),
        ).rejects.toThrow(NESTED);
        expect(await dump()).toEqual(before);
    });

    test("two that merely overlap both run", async () => {
        await Promise.all([
            transact(db, LIB, (tx) => tx.advanceItemVersion(9)),
            transact(db, OTHER, (tx) => tx.advanceItemVersion(8)),
            mutateItem(db, LIB, "ITEM0001", () => {}),
        ]);
        expect((await db.libraries.get(LIB))?.itemVersion).toBe(9);
        expect((await db.libraries.get(OTHER))?.itemVersion).toBe(8);
        expect((await db.items.get([LIB, "ITEM0001"]))?.synced).toBe(0);
    });
});
