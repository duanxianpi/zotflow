/**
 * The account's libraries: the one computation of access and mode behind
 * the sync engine and the pages, and the layer's `library.changed`.
 */
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { createLibraryLayer, SyncModes } from "modules/library/worker";

import { createTestStore } from "../../store/test-store";

import type { AccountFacts, AccountOptions } from "modules/backend/worker";
import type { LibraryEvents } from "modules/library/protocol/events";
import type { LibrarySyncMode } from "modules/library/core/modes";
import type { ZotFlowDB } from "modules/store/worker";

const USER = 1;
const READ_WRITE = { library: true, write: true };

let store: ZotFlowDB;
let facts: AccountFacts;

beforeEach(async () => {
    store = await createTestStore();
    facts = {
        userID: USER,
        username: "test-user",
        displayName: "Test User",
        access: {
            user: { ...READ_WRITE, files: true, notes: true },
            groups: { 7: READ_WRITE, 8: { library: true, write: false } },
        },
        groups: [7, 8, 9].map((id) => ({ id, name: `Group ${id}` })),
    } as unknown as AccountFacts;
});

afterEach(() => store.delete());

function setup(
    modes: Record<string, LibrarySyncMode> | null = {},
    { groupAccess = true } = {},
) {
    const syncModes = new SyncModes();
    if (modes !== null) syncModes.set(modes);
    const changes: LibraryEvents["library.changed"][] = [];
    const asked: (AccountOptions | undefined)[] = [];
    const layer = createLibraryLayer({
        store,
        backend: {
            account: (_signal, options) => {
                asked.push(options);
                return Promise.resolve(facts);
            },
            capabilities: {
                write: true,
                files: true,
                groups: true,
                groupAccess,
            },
        },
        accountRow: "web",
        modes: syncModes,
        changed: (change) => changes.push(change),
    });
    return { ...layer, syncModes, changes, asked };
}

describe("the library layer", () => {
    test("is empty until the account is known", async () => {
        const { libraries, facade } = setup();

        expect(await facade.list()).toEqual([]);
        expect(await facade.snapshot()).toEqual([]);
        expect(await libraries.mode(USER)).toBe("ignored");
        expect(await libraries.canEditNotes(USER)).toBe(false);
        await expect(libraries.syncOrder()).rejects.toThrow(/not found/);
    });

    test("only the user's refresh does not wait out a rate limit", async () => {
        const { libraries, facade, asked } = setup();

        await facade.refreshAccount();
        await libraries.refresh(new AbortController().signal);

        expect(asked).toEqual([{ wait: false }, undefined]);
    });

    test("stores the account and lists its libraries", async () => {
        const { facade, changes } = setup({ [USER]: "readonly" });

        expect(await facade.refreshAccount()).toEqual({
            userID: USER,
            username: "test-user",
            displayName: "Test User",
            libraryIDs: [7, 8, 9, USER],
        });

        expect(changes).toEqual([{ cause: "account" }]);
        expect(
            (await facade.list()).map((l) => [
                l.id,
                l.type,
                l.name,
                l.defaultMode,
                l.mode,
            ]),
        ).toEqual([
            [USER, "user", "My Library", "bidirectional", "readonly"],
            [7, "group", "Group 7", "bidirectional", "bidirectional"],
            [8, "group", "Group 8", "readonly", "readonly"],
            [9, "group", "Group 9", "ignored", "ignored"],
        ]);
    });

    test("gives the engine, the pages and the mirror the same mode", async () => {
        const cases: (Record<string, LibrarySyncMode> | null)[] = [
            null,
            {},
            { 7: "ignored", 8: "bidirectional", 9: "readonly" },
        ];
        for (const modes of cases) {
            const { libraries, facade } = setup(modes);
            await facade.refreshAccount();

            const listed = (await facade.list()).map((l) => [l.id, l.mode]);
            expect(listed).toHaveLength(4);
            for (const [id, mode] of listed) {
                expect(await libraries.mode(id as number)).toBe(mode);
            }
            expect(
                new Map(
                    (await facade.snapshot()).map((l) => [l.libraryID, l.mode]),
                ),
            ).toEqual(new Map(listed as [number, LibrarySyncMode][]));
        }
    });

    test("groups start read-only where the server does not tell their access", async () => {
        facts.access.groups = { all: READ_WRITE };
        const { libraries, facade } = setup(
            { 7: "bidirectional" },
            { groupAccess: false },
        );
        await facade.refreshAccount();

        expect(
            (await facade.list()).map((l) => [l.id, l.defaultMode, l.mode]),
        ).toEqual([
            [USER, "bidirectional", "bidirectional"],
            [7, "readonly", "bidirectional"],
            [8, "readonly", "readonly"],
            [9, "readonly", "readonly"],
        ]);
        expect(await libraries.canEditNotes(7)).toBe(true);
        expect(await libraries.canEditNotes(8)).toBe(false);
    });

    test("ignores a library the account lacks, whatever the settings say", async () => {
        const { libraries, facade } = setup({ 99: "bidirectional" });
        facts.access.groups = { all: READ_WRITE };
        await facade.refreshAccount();

        expect(await libraries.mode(99)).toBe("ignored");
        expect(await libraries.canEditNotes(99)).toBe(false);
    });

    test("notes may be edited where the library syncs both ways and may be written", async () => {
        const { libraries, facade, syncModes } = setup();
        await facade.refreshAccount();

        expect(await libraries.canEditNotes(7)).toBe(true);
        expect(await libraries.canEditNotes(8)).toBe(false);
        syncModes.set({ 7: "readonly" });
        expect(await libraries.canEditNotes(7)).toBe(false);

        facts.access.user!.notes = false;
        await facade.refreshAccount();
        expect(await libraries.mode(USER)).toBe("bidirectional");
        expect(await libraries.canEditNotes(USER)).toBe(false);
    });

    test("reports changed modes once they apply, until it is disposed", async () => {
        const layer = setup();
        const { libraries, facade, syncModes, changes } = layer;
        await facade.refreshAccount();
        changes.length = 0;

        syncModes.set({ 7: "ignored" });
        expect(changes).toEqual([{ cause: "modes" }]);
        expect(await libraries.mode(7)).toBe("ignored");

        layer.dispose();
        syncModes.set({});
        expect(changes).toHaveLength(1);
    });
});
