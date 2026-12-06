/**
 * ConnectionManager over a real SettingsStore (in memory) and a fake worker:
 * which config reaches the worker, when keys are verified, and what the
 * user is told.
 */
import { describe, expect, test, vi } from "vitest";

import {
    CONNECTION_SETTINGS,
    NO_WEB_ACCOUNT,
} from "connection/contracts/settings";
import { hashApiKey } from "connection/main/key-hash";
import { ConnectionManager, KEYS_PAGE } from "connection/main/manager";
import { SettingsStore } from "settings/main/store";
import { ZotFlowError, ZotFlowErrorCode } from "shared/error";
import { SYNC_SETTINGS } from "sync/contracts/settings";
import { WEBDAV_SETTINGS } from "webdav/contracts/settings";

import type { ConnectOutcome } from "app/contracts/connection";
import type { ConnectionInfo, WebKeyInfo } from "connection/contracts/api";
import type { ConnectionConfig } from "connection/contracts/config";
import type { ConnectionManagerDeps } from "connection/main/manager";
import type { SettingsBackends } from "settings/main/store";

const ALICE: WebKeyInfo = { userID: 7, username: "alice" };
const BOB: WebKeyInfo = { userID: 8, username: "bob" };

function failure(code: ZotFlowErrorCode) {
    return new ZotFlowError(code, "ZoteroWebApi", `failed with ${code}`);
}

async function memorySettings(
    secrets: Record<string, string> = {},
    device: Record<string, unknown> = {},
) {
    const local = new Map<string, unknown>([
        ["zotflow:device", { version: 1, values: device }],
    ]);
    const secretMap = new Map(Object.entries(secrets));
    const backends: SettingsBackends = {
        data: {
            load: async () => ({ version: 2, settings: {} }),
            save: async () => {},
        },
        device: {
            load: () => structuredClone(local.get("zotflow:device") ?? null),
            save: (d) => local.set("zotflow:device", structuredClone(d)),
        },
        secrets: {
            get: (id) => secretMap.get(id) ?? null,
            set: (id, value) => secretMap.set(id, value),
        },
    };
    return SettingsStore.open({
        backends,
        slices: [CONNECTION_SETTINGS, WEBDAV_SETTINGS, SYNC_SETTINGS],
        log: { log: vi.fn() },
        notify: { notify: vi.fn() },
    });
}

/**
 * The manager with a fake worker. `accounts` says whose each key is; a key
 * not in it is rejected. The worker serves whatever config it last got,
 * unless `outcomes` says otherwise.
 */
async function setup(
    options: {
        key?: string;
        device?: Record<string, unknown>;
        accounts?: Record<string, WebKeyInfo>;
        legacyDb?: boolean;
    } = {},
) {
    const settings = await memorySettings(
        options.key === undefined ? {} : { zoteroapikey: options.key },
        options.device,
    );
    let accounts = options.accounts ?? { K1: ALICE };
    let offline = false;
    const verifyWebKey = vi.fn(async (apiKey: string) => {
        if (offline) throw failure(ZotFlowErrorCode.NETWORK_ERROR);
        const account = accounts[apiKey];
        if (account === undefined) throw failure(ZotFlowErrorCode.AUTH_INVALID);
        return account;
    });
    let gen = 0;
    let serving: ConnectionConfig | null = null;
    const outcomes: ConnectOutcome[] = [];
    const connect = vi.fn(async (config: ConnectionConfig | null) => {
        const forced = outcomes.shift();
        if (forced !== undefined) {
            gen = forced.gen;
            if (forced.status === "failed") serving = null;
            return forced;
        }
        if (config === null) {
            serving = null;
            return { status: "disconnected" as const, gen: ++gen };
        }
        const same = serving?.userID === config.userID;
        serving = config;
        return same
            ? { status: "updated" as const, gen }
            : { status: "connected" as const, gen: ++gen };
    });
    const info = vi.fn(async (): Promise<ConnectionInfo> => ({
        userID: serving?.userID ?? 0,
        dbName: `db-${serving?.userID}`,
        legacyDb: options.legacyDb ?? false,
    }));
    const notify = vi.fn();
    const deps: ConnectionManagerDeps = {
        appId: "vault",
        settings,
        verifyWebKey,
        connect,
        info,
        hashKey: hashApiKey,
        log: { log: vi.fn() },
        notify: { notify },
    };
    const manager = new ConnectionManager(deps);
    const changed = vi.fn();
    manager.onChange(changed);
    // As the feature does: every relevant change runs the manager again.
    settings.watch(
        CONNECTION_SETTINGS,
        (v) => [v.zoteroapikey, v.webAccount, v.legacyDbUserID],
        () => void manager.schedule(),
    );
    settings.watch(
        WEBDAV_SETTINGS,
        (v) => v,
        () => void manager.schedule(),
    );
    settings.watch(
        SYNC_SETTINGS,
        (v) => v.librariesConfig,
        () => void manager.schedule(),
    );
    /** Let background work (the key check, re-runs) finish. */
    const settle = async () => {
        for (let i = 0; i < 5; i++) {
            await new Promise((resolve) => setTimeout(resolve, 0));
            await manager.schedule();
        }
    };
    return {
        manager,
        settings,
        verifyWebKey,
        connect,
        info,
        notify,
        changed,
        outcomes,
        settle,
        setAccounts: (next: Record<string, WebKeyInfo>) => {
            accounts = next;
        },
        setOffline: (value: boolean) => {
            offline = value;
        },
        configs: () =>
            connect.mock.calls.map(([c]) =>
                c === null ? null : `${c.userID}:${c.apiKey}`,
            ),
    };
}

/** Device values for a key this device verified before. */
async function known(key: string, account: WebKeyInfo, extra = {}) {
    return {
        webAccount: { ...account, keyHash: await hashApiKey(key) },
        ...extra,
    };
}

describe("ConnectionManager", () => {
    test("without a key: nothing to open", async () => {
        const t = await setup();

        await t.manager.schedule();

        expect(t.manager.status).toEqual({ kind: "noKey" });
        expect(t.connect).not.toHaveBeenCalled();
        expect(t.verifyWebKey).not.toHaveBeenCalled();
    });

    test("a new key is verified, its account kept, then the connection opens", async () => {
        const t = await setup({ key: "K1" });

        await t.manager.schedule();
        await t.settle();

        expect(t.verifyWebKey).toHaveBeenCalledTimes(1);
        expect(t.settings.get(CONNECTION_SETTINGS).webAccount).toEqual({
            ...ALICE,
            keyHash: await hashApiKey("K1"),
        });
        expect(t.connect).toHaveBeenCalledWith({
            backend: "web",
            appId: "vault",
            userID: 7,
            apiKey: "K1",
            legacyDb: false,
            webdav: null,
            syncModes: {},
        });
        expect(t.manager.status).toMatchObject({
            kind: "connected",
            account: { username: "alice" },
            info: { dbName: "db-7" },
            keyRejected: false,
            problem: null,
        });
    });

    test("a known key opens at once, then is checked once in the background", async () => {
        const t = await setup({ key: "K1", device: await known("K1", ALICE) });
        t.verifyWebKey.mockImplementation(
            () => new Promise(() => {}), // Zotero never answers.
        );

        await t.manager.schedule();

        expect(t.configs()).toEqual(["7:K1"]);
        expect(t.manager.status).toMatchObject({ kind: "connected" });
        expect(t.verifyWebKey).toHaveBeenCalledTimes(1);

        await t.manager.schedule();
        expect(t.verifyWebKey).toHaveBeenCalledTimes(1);
    });

    test("a new key waits for the network, and connects when it is back", async () => {
        const t = await setup({ key: "K1" });
        t.setOffline(true);

        await t.manager.schedule();

        expect(t.manager.status).toEqual({ kind: "offline" });
        expect(t.connect).not.toHaveBeenCalled();
        expect(t.notify).not.toHaveBeenCalled();

        t.setOffline(false);
        t.manager.online();
        await t.settle();

        expect(t.configs()[0]).toBe("7:K1");
        expect(t.manager.status).toMatchObject({ kind: "connected" });
    });

    test("a rejected new key opens nothing and is reported once, with the keys page", async () => {
        const t = await setup({ key: "BAD" });

        await t.manager.schedule();
        await t.manager.schedule();

        expect(t.manager.status).toEqual({ kind: "rejected" });
        expect(t.connect).not.toHaveBeenCalled();
        expect(t.notify).toHaveBeenCalledTimes(1);
        expect(t.notify).toHaveBeenCalledWith(
            "warning",
            expect.stringContaining("did not accept"),
            KEYS_PAGE,
        );
    });

    test("a known key that now belongs to someone else switches the connection", async () => {
        const t = await setup({ key: "K1", device: await known("K1", ALICE) });
        t.setAccounts({ K1: BOB });

        await t.manager.schedule();
        await t.settle();

        expect(t.configs()).toEqual(["7:K1", "8:K1"]);
        expect(t.settings.get(CONNECTION_SETTINGS).webAccount.userID).toBe(8);
        expect(t.manager.status).toMatchObject({
            kind: "connected",
            account: { username: "bob" },
        });
    });

    test("a known key Zotero no longer accepts keeps the connection and says so", async () => {
        const t = await setup({ key: "K1", device: await known("K1", ALICE) });
        t.setAccounts({});

        await t.manager.schedule();
        await t.settle();

        expect(t.configs()).toEqual(["7:K1"]);
        expect(t.manager.status).toMatchObject({
            kind: "connected",
            keyRejected: true,
        });
        expect(t.notify).toHaveBeenCalledWith(
            "warning",
            expect.any(String),
            KEYS_PAGE,
        );
    });

    test("useKey verifies once and saves the key with its account", async () => {
        const t = await setup();

        await expect(t.manager.useKey("K1")).resolves.toEqual(ALICE);
        await t.settle();

        expect(t.verifyWebKey).toHaveBeenCalledTimes(1);
        expect(t.settings.get(CONNECTION_SETTINGS).zoteroapikey).toBe("K1");
        expect(t.configs()).toEqual(["7:K1"]);
    });

    test("useKey saves nothing for a key Zotero rejects", async () => {
        const t = await setup();

        await expect(t.manager.useKey("BAD")).rejects.toMatchObject({
            code: ZotFlowErrorCode.AUTH_INVALID,
        });

        expect(t.settings.get(CONNECTION_SETTINGS).zoteroapikey).toBe("");
        expect(t.connect).not.toHaveBeenCalled();
    });

    test("removing the key closes the connection", async () => {
        const t = await setup({ key: "K1", device: await known("K1", ALICE) });
        await t.manager.schedule();

        await t.manager.removeKey();
        await t.settle();

        expect(t.configs()).toEqual(["7:K1", null]);
        expect(t.settings.get(CONNECTION_SETTINGS).webAccount).toEqual(
            NO_WEB_ACCOUNT,
        );
        expect(t.manager.status).toEqual({ kind: "noKey" });
    });

    test("WebDAV credentials go to the open connection", async () => {
        const t = await setup({ key: "K1", device: await known("K1", ALICE) });
        await t.manager.schedule();

        await t.settings.update(WEBDAV_SETTINGS, {
            useWebDav: true,
            webDavUrl: "https://dav.example.com/zotero/",
            webDavUser: "u",
            webdavpassword: "p",
        });
        await t.settle();

        expect(t.connect).toHaveBeenLastCalledWith(
            expect.objectContaining({
                userID: 7,
                webdav: {
                    url: "https://dav.example.com/zotero/",
                    user: "u",
                    password: "p",
                },
            }),
        );
        expect(t.manager.status).toMatchObject({ kind: "connected" });
    });

    test("library sync modes go to the open connection", async () => {
        const t = await setup({ key: "K1", device: await known("K1", ALICE) });
        await t.manager.schedule();

        await t.settings.update(SYNC_SETTINGS, {
            librariesConfig: {
                7: { mode: "bidirectional" },
                9: { mode: "ignored" },
            },
        });
        await t.settle();

        expect(t.connect).toHaveBeenLastCalledWith(
            expect.objectContaining({
                userID: 7,
                syncModes: { 7: "bidirectional", 9: "ignored" },
            }),
        );
        expect(t.manager.status).toMatchObject({ kind: "connected" });
    });

    test("remembers a claimed zotflow-dev, and passes the hint next time", async () => {
        const t = await setup({
            key: "K1",
            device: await known("K1", ALICE),
            legacyDb: true,
        });

        await t.manager.schedule();
        await t.settle();

        expect(t.settings.get(CONNECTION_SETTINGS).legacyDbUserID).toBe(7);
        expect(t.connect).toHaveBeenLastCalledWith(
            expect.objectContaining({ legacyDb: true }),
        );
    });

    test("forgets a remembered claim the database no longer holds", async () => {
        const t = await setup({
            key: "K1",
            device: await known("K1", ALICE, { legacyDbUserID: 7 }),
        });

        await t.manager.schedule();

        expect(t.connect.mock.calls[0]?.[0]).toMatchObject({ legacyDb: true });
        expect(t.settings.get(CONNECTION_SETTINGS).legacyDbUserID).toBe(0);
    });

    test("a fallback keeps showing the account still connected", async () => {
        const t = await setup({ key: "K1", device: await known("K1", ALICE) });
        await t.manager.schedule();
        t.outcomes.push({
            status: "fellBack",
            gen: 3,
            error: { code: "DB_OPEN_FAILED", message: "blocked" },
        });

        await t.manager.useKey("K2").catch(() => {});
        t.setAccounts({ K1: ALICE, K2: BOB });
        await t.manager.useKey("K2");
        await t.settle();

        expect(t.notify).toHaveBeenCalledWith(
            "error",
            "ZotFlow could not open the Zotero connection for bob: blocked. It stays connected as alice.",
        );
        expect(t.manager.status).toMatchObject({
            kind: "connected",
            account: { username: "alice" },
            problem: expect.stringContaining("blocked"),
        });
    });

    test("a failed open reports it and shows nothing connected", async () => {
        const t = await setup({ key: "K1", device: await known("K1", ALICE) });
        t.outcomes.push({
            status: "failed",
            gen: 1,
            error: { code: "DB_OPEN_FAILED", message: "quota" },
        });

        await t.manager.schedule();

        expect(t.manager.status).toEqual({
            kind: "failed",
            message: "ZotFlow could not open the Zotero connection: quota",
        });
        expect(t.notify).toHaveBeenCalledWith(
            "error",
            "ZotFlow could not open the Zotero connection: quota",
        );
    });

    test("tells listeners about every status change", async () => {
        const t = await setup({ key: "K1" });

        await t.manager.schedule();

        expect(t.changed.mock.calls.length).toBeGreaterThanOrEqual(3);
    });

    test("does nothing once disposed", async () => {
        const t = await setup({ key: "K1" });
        t.manager.dispose();

        await t.manager.schedule();

        expect(t.verifyWebKey).not.toHaveBeenCalled();
    });
});

describe("ConnectionManager, unchanged configs", () => {
    test("are not sent again, and the status returns to where it settled", async () => {
        const t = await setup({ key: "K1", device: await known("K1", ALICE) });
        await t.manager.schedule();
        await t.settle();

        // The account is checked again (say, the device entry was reset):
        // same key, same user, same config.
        await t.settings.update(CONNECTION_SETTINGS, {
            webAccount: NO_WEB_ACCOUNT,
        });
        await t.settle();

        expect(t.configs()).toEqual(["7:K1"]);
        expect(t.manager.status).toMatchObject({ kind: "connected" });
    });
});
