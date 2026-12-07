/**
 * One-call setup for a SyncEngine under test.
 *
 * Wires the real `SyncEngine`, a real backend — `WebBackend` (over
 * zotero-api-client) or `LocalBackend`, by `options.backend`, else the
 * `ZF_BACKEND` environment variable — `Libraries`, `ConflictResolver`
 * and Dexie schema to the fake network (the fake server's matching flavor).
 * Only the edges are substituted (the network, the log, the removal hook);
 * everything between them is production code.
 */
import { LocalBackend, WebBackend } from "modules/backend/worker";
import { ZoteroWebApi } from "modules/backend/worker";
import { Libraries, SyncModes } from "modules/library/worker";
import { ConflictResolver, SyncEngine } from "modules/sync/worker";

import { db, resetDb, seedLibrary } from "./db";
import { createFakeLog } from "./log";
import { createFakeZoteroServer } from "./zotero-server";

import type { Backend } from "modules/backend/worker";
import type { Converter } from "modules/convert/worker";
import type { AnyIDBZoteroItem } from "modules/store/core/schema";
import type { ZoteroKeyAccess } from "common/zotero/api";
import type { LibrarySyncMode } from "modules/library/core/modes";
import type { LibraryRun } from "modules/sync/worker/library-run";
import type { FakeLog } from "./log";
import type { FakeZoteroServer } from "./zotero-server";

export const API_KEY = "TESTKEY";
export const USER_ID = 1;
export const SERVER_ID = "FAKESERVER01";

/** The backend the sync suites run against (`npm run test:sync-local`, or `ZF_BACKEND=local`, for Local). */
export const BACKEND: "web" | "local" =
    process.env.ZF_BACKEND === "local" ? "local" : "web";

export interface SyncHarnessOptions {
    /** Defaults to `BACKEND`. */
    backend?: "web" | "local";
    /** Sync mode for the personal library. Defaults to bidirectional. */
    mode?: LibrarySyncMode;
    /** Extra group libraries, seeded into both the DB and the key. */
    groups?: { id: number; mode?: LibrarySyncMode; name?: string }[];
    /** Override the key's access block, e.g. to revoke notes permission. */
    access?: ZoteroKeyAccess;
    /** Seed the personal library row with these versions. */
    versions?: { itemVersion?: number; collectionVersion?: number };
    /** Leave the personal library without a mode. */
    omitLibraryConfig?: boolean;
    /** Skip writing the key row, to exercise the AUTH_INVALID path. */
    omitKey?: boolean;
    /** Shows note HTML as Markdown in conflicts. */
    converter?: Converter;
    /** Runs after each removal is noted in `removed`; may reject. */
    onItemsRemoved?: () => Promise<void>;
    /** Local only: the write key ZotFlow holds (default: the server's). */
    localWriteKey?: () => string;
}

/** Rows the engine or the resolver reported removed. */
export interface RemovedReport {
    libraryID: number;
    keys: string[];
}

export interface SyncHarness {
    sync: SyncEngine;
    /** A run of the personal library, to call one phase of a sync with. */
    run(): LibraryRun;
    server: FakeZoteroServer;
    /** The log every part writes to. */
    host: FakeLog;
    /** Each library's mode; change it in place. */
    modes: Record<string, LibrarySyncMode>;
    /** The worker's global modes: `set` replaces `modes`. */
    syncModes: SyncModes;
    backend: Backend;
    conflicts: ConflictResolver;
    /** What `onItemsRemoved` was told, in order. */
    removed: RemovedReport[];
    /** Libraries the resolver reported changed. */
    changed: number[];
    /** Libraries the engine reported changed, one entry per library sync. */
    synced: number[];
    /** Tear down the fetch patch. Safe to call twice. */
    dispose(): void;
}

const DEFAULT_ACCESS: ZoteroKeyAccess = {
    user: { library: true, files: true, notes: true, write: true },
    groups: { all: { library: true, write: true } },
};

export async function createSyncHarness(
    options: SyncHarnessOptions = {},
): Promise<SyncHarness> {
    const {
        mode = "bidirectional",
        groups = [],
        access = DEFAULT_ACCESS,
        versions = {},
        omitLibraryConfig = false,
        omitKey = false,
    } = options;

    await resetDb();
    const store = db;

    if (!omitKey) {
        await store.keys.put({
            key: API_KEY,
            userID: USER_ID,
            username: "test-user",
            displayName: "Test User",
            access,
            joinedGroups: groups.map((g) => g.id),
        });
    }

    await seedLibrary({
        id: USER_ID,
        type: "user",
        name: "My Library",
        itemVersion: versions.itemVersion ?? 0,
        collectionVersion: versions.collectionVersion ?? 0,
    });
    for (const g of groups) {
        await seedLibrary({
            id: g.id,
            type: "group",
            name: g.name ?? `Group ${g.id}`,
            itemVersion: 0,
            collectionVersion: 0,
        });
    }

    const modes: Record<string, LibrarySyncMode> = {};
    if (!omitLibraryConfig) modes[USER_ID] = mode;
    for (const g of groups) modes[g.id] = g.mode ?? "bidirectional";

    const host = createFakeLog();
    const flavor = options.backend ?? BACKEND;
    const server = createFakeZoteroServer({
        flavor,
        serverID: SERVER_ID,
        apiKey: API_KEY,
        userID: USER_ID,
        joinedGroups: groups.map((g) => g.id),
    });
    // A server is never behind what was synced from it.
    server
        .library(USER_ID)
        .advanceTo(
            Math.max(
                versions.itemVersion ?? 0,
                versions.collectionVersion ?? 0,
            ),
        );
    server.install();

    const removed: RemovedReport[] = [];
    const onItemsRemoved = (libraryID: number, rows: AnyIDBZoteroItem[]) => {
        removed.push({ libraryID, keys: rows.map((r) => r.key) });
        return options.onItemsRemoved?.() ?? Promise.resolve();
    };
    const changed: number[] = [];
    const synced: number[] = [];

    // Backoff waits are real seconds; tests take them instantly.
    const sleep = () => Promise.resolve();
    const web = new ZoteroWebApi(API_KEY);
    const backend: Backend =
        flavor === "local"
            ? new LocalBackend({
                  fetch: (url, init) => globalThis.fetch(url, init),
                  serverID: SERVER_ID,
                  apiKey: options.localWriteKey ?? (() => API_KEY),
                  log: host.log,
              })
            : new WebBackend({
                  client: () => web.client,
                  log: host.log,
                  sleep,
              });
    const syncModes = new SyncModes();
    syncModes.set(modes);
    const sync = new SyncEngine(
        {
            store,
            backend,
            libraries: new Libraries({
                store,
                backend,
                accountRow: API_KEY,
                modes: syncModes,
            }),
            log: host.log,
            onItemsRemoved,
            onChanged: (libraryID) => synced.push(libraryID),
        },
        { sleep },
    );
    const conflicts = new ConflictResolver({
        store,
        log: host.log,
        converter: options.converter,
        onItemsRemoved,
        onChanged: (libraryID) => changed.push(libraryID),
    });

    let disposed = false;
    return {
        sync,
        run: () => sync.run({ type: "user", id: USER_ID }),
        server,
        host,
        modes,
        syncModes,
        backend,
        conflicts,
        removed,
        changed,
        synced,
        dispose() {
            if (disposed) return;
            disposed = true;
            server.restore();
        },
    };
}
