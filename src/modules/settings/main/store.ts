import {
    nextDataFile,
    parseDataFile,
    parseDeviceFile,
    serializeDataFile,
    serializeDeviceFile,
} from "modules/settings/core/files";
import { planOpen } from "modules/settings/core/open";
import { readSlice } from "modules/settings/core/read";
import { indexKeys, isUsable, sameValue } from "modules/settings/core/slice";
import { toDisposable } from "common/lifecycle";

import type { LogLevel } from "app/protocol/hosts";
import type { SettingsSlice } from "modules/settings/core/slice-types";
import type { DataFile } from "modules/settings/core/files";
import type { IndexedKey } from "modules/settings/core/slice";
import type { Disposable } from "common/lifecycle";

const CONTEXT = "Settings";

/** Where the three areas are stored; in the plugin, Obsidian's APIs. */
export interface SettingsBackends {
    /** data.json: `plugin.loadData()` / `saveData()`. */
    data: {
        load(): Promise<unknown>;
        save(data: Record<string, unknown>): Promise<void>;
    };
    /** This vault on this device: `app.loadLocalStorage()` / `saveLocalStorage()`. */
    device: {
        load(): unknown;
        save(data: Record<string, unknown>): void;
    };
    /** `app.secretStorage`. */
    secrets: {
        get(id: string): string | null;
        set(id: string, value: string): void;
    };
}

/** The settings as features use them (`ctx.settings`). */
export interface Settings {
    /** A slice's current values. */
    get<V extends object>(slice: SettingsSlice<V>): Readonly<V>;
    /**
     * Write some of a slice's values, each to its own store. A value the
     * slice would not accept is a programming error: the promise rejects
     * and nothing is written. If a store fails, the promise rejects too, and
     * the values are what was stored until then.
     */
    update<V extends object>(
        slice: SettingsSlice<V>,
        patch: Partial<V>,
    ): Promise<void>;
    /**
     * Call `onChange` with `select(values)` whenever that changes (by
     * structure, not identity), after a write here or a reload of data.json
     * changed outside. Not called for the current value.
     */
    watch<V extends object, T>(
        slice: SettingsSlice<V>,
        select: (values: Readonly<V>) => T,
        onChange: (value: T) => void,
    ): Disposable;
}

export interface SettingsLogger {
    log(
        level: LogLevel,
        message: string,
        context: string,
        details?: unknown,
    ): void;
}

export interface SettingsNotifier {
    notify(type: "warning", message: string): void;
}

export interface SettingsStoreOptions {
    backends: SettingsBackends;
    /** Every slice of the plugin (`SETTINGS_SLICES`). */
    slices: readonly SettingsSlice<object>[];
    log: SettingsLogger;
    notify: SettingsNotifier;
}

interface Watcher {
    readonly slice: SettingsSlice<object>;
    readonly select: (values: Readonly<object>) => unknown;
    readonly onChange: (value: unknown) => void;
    last: unknown;
}

export const DEVICE_RESET_MESSAGE =
    "ZotFlow's settings for this device were not found, so they start from their defaults. Check them in ZotFlow's settings.";

/**
 * The plugin's settings over three stores (architecture decision 9):
 * data.json for what syncs with the vault, this device's localStorage for
 * what belongs to the device, SecretStorage for credentials.
 *
 * Opening applies the upgrade and repair steps of `planOpen`. Writes and
 * reloads run one at a time. A stored value a slice cannot use is read as
 * its default and logged once per load; the stored value stays until the
 * setting is written.
 */
export class SettingsStore implements Settings {
    private readonly index: ReadonlyMap<string, IndexedKey>;
    private readonly secretKeys: ReadonlySet<string>;
    private readonly registered: ReadonlySet<SettingsSlice<object>>;
    private data: DataFile = parseDataFile(null);
    private device: Readonly<Record<string, unknown>> = {};
    private readonly cache = new Map<SettingsSlice<object>, object>();
    private readonly warned = new Set<string>();
    private readonly watchers = new Set<Watcher>();
    private readonly listeners = new Set<() => void>();
    private queue: Promise<unknown> = Promise.resolve();

    private constructor(private readonly options: SettingsStoreOptions) {
        this.index = indexKeys(options.slices);
        this.registered = new Set(options.slices);
        this.secretKeys = new Set(
            [...this.index]
                .filter(([, key]) => key.area === "secret")
                .map(([name]) => name),
        );
    }

    static async open(options: SettingsStoreOptions): Promise<SettingsStore> {
        const store = new SettingsStore(options);
        await store.load(true);
        return store;
    }

    get<V extends object>(slice: SettingsSlice<V>): Readonly<V> {
        const key = slice as SettingsSlice<object>;
        if (!this.registered.has(key)) {
            throw new Error(
                `Settings slice ${slice.id} is not in SETTINGS_SLICES`,
            );
        }
        const cached = this.cache.get(key);
        if (cached !== undefined) return cached as V;
        const { values, unusable } = readSlice(slice, {
            shared: this.data.settings,
            device: this.device,
            secret: (id) => this.options.backends.secrets.get(id),
        });
        for (const name of unusable) {
            if (this.warned.has(name)) continue;
            this.warned.add(name);
            this.options.log.log(
                "warn",
                `The stored value of setting "${name}" cannot be used; using its default`,
                CONTEXT,
            );
        }
        this.cache.set(key, values);
        return values;
    }

    update<V extends object>(
        slice: SettingsSlice<V>,
        patch: Partial<V>,
    ): Promise<void> {
        // Checked before queueing: a bad call writes nothing.
        const entries = Object.entries(patch as Record<string, unknown>);
        for (const [name, value] of entries) {
            const key = this.index.get(name);
            if (key === undefined || key.sliceId !== slice.id) {
                return Promise.reject(
                    new Error(`Setting "${name}" is not in slice ${slice.id}`),
                );
            }
            if (!isUsable(key.def, value)) {
                return Promise.reject(
                    new Error(`Invalid value for setting "${name}"`),
                );
            }
        }
        return this.enqueue(async () => {
            const shared: Record<string, unknown> = {};
            const device: Record<string, unknown> = { ...this.device };
            let sharedChanged = false;
            let deviceChanged = false;
            try {
                for (const [name, value] of entries) {
                    const area = this.index.get(name)?.area;
                    if (area === "shared") {
                        shared[name] = value;
                        sharedChanged = true;
                    } else if (area === "device") {
                        device[name] = value;
                        deviceChanged = true;
                    } else {
                        this.options.backends.secrets.set(
                            name,
                            value as string,
                        );
                    }
                }
                if (deviceChanged) {
                    this.options.backends.device.save(
                        serializeDeviceFile(device),
                    );
                    this.device = device;
                }
                if (sharedChanged) {
                    const next = nextDataFile(
                        this.data,
                        shared,
                        this.secretKeys,
                    );
                    await this.options.backends.data.save(
                        serializeDataFile(next),
                    );
                    this.data = next;
                }
            } finally {
                // A failed write may have stored part of it.
                this.changed();
            }
        });
    }

    watch<V extends object, T>(
        slice: SettingsSlice<V>,
        select: (values: Readonly<V>) => T,
        onChange: (value: T) => void,
    ): Disposable {
        const watcher: Watcher = {
            slice,
            select: select as (values: Readonly<object>) => unknown,
            onChange: onChange as (value: unknown) => void,
            last: select(this.get(slice)),
        };
        this.watchers.add(watcher);
        return toDisposable(() => this.watchers.delete(watcher));
    }

    /** Call `listener` after any change; for the settings tab to redraw. */
    onAnyChange(listener: () => void): Disposable {
        this.listeners.add(listener);
        return toDisposable(() => this.listeners.delete(listener));
    }

    /** The value of one setting by name, for the settings tab's controls. */
    readKey(name: string): unknown {
        const key = this.index.get(name);
        if (key === undefined) return undefined;
        const slice = this.options.slices.find((s) => s.id === key.sliceId);
        return slice === undefined
            ? undefined
            : (this.get(slice) as Record<string, unknown>)[name];
    }

    /** Write one setting by name, for the settings tab's controls. */
    writeKey(name: string, value: unknown): Promise<void> {
        const key = this.index.get(name);
        const slice = this.options.slices.find((s) => s.id === key?.sliceId);
        if (slice === undefined) {
            return Promise.reject(new Error(`Unknown setting "${name}"`));
        }
        return this.update(slice, { [name]: value });
    }

    /** data.json changed outside the plugin (sync): read it again. */
    reload(): Promise<void> {
        return this.enqueue(() => this.load(false));
    }

    private async load(opening: boolean): Promise<void> {
        const { backends, log, notify } = this.options;
        const data = parseDataFile(await backends.data.load());
        if (!opening && !data.existed && this.data.existed) {
            // Likely caught while another tool rewrites it. Taking it for a
            // fresh install would save defaults over the user's settings.
            log.log(
                "warn",
                "data.json could not be read or is empty; keeping the current settings",
                CONTEXT,
            );
            return;
        }
        const device = parseDeviceFile(backends.device.load());
        const plan = planOpen(
            data,
            device,
            (id) => backends.secrets.get(id),
            this.index,
        );

        for (const [id, value] of plan.secrets) backends.secrets.set(id, value);
        if (plan.saveDevice) {
            backends.device.save(serializeDeviceFile(plan.deviceValues));
        }
        if (plan.data !== undefined) {
            await backends.data.save(serializeDataFile(plan.data));
        }
        this.data = plan.data ?? data;
        this.device = plan.deviceValues;

        if (plan.secrets.length > 0 || plan.data !== undefined) {
            log.log("info", "Upgraded the stored settings", CONTEXT, {
                movedSecrets: plan.secrets.map(([id]) => id),
                copiedDeviceKeys: plan.copiedDeviceKeys,
                dataVersion: plan.data?.version,
            });
        }
        if (plan.deviceReset) {
            log.log("warn", "This device's settings were reset", CONTEXT);
            notify.notify("warning", DEVICE_RESET_MESSAGE);
        }
        this.warned.clear();
        if (!opening) this.changed();
    }

    private changed(): void {
        this.cache.clear();
        for (const watcher of [...this.watchers]) {
            if (!this.watchers.has(watcher)) continue;
            try {
                const next = watcher.select(this.get(watcher.slice));
                if (sameValue(watcher.last, next)) continue;
                watcher.last = next;
                watcher.onChange(next);
            } catch (error) {
                this.options.log.log(
                    "error",
                    `A watcher of ${watcher.slice.id} settings failed`,
                    CONTEXT,
                    error,
                );
            }
        }
        for (const listener of [...this.listeners]) {
            try {
                listener();
            } catch (error) {
                this.options.log.log(
                    "error",
                    "A settings listener failed",
                    CONTEXT,
                    error,
                );
            }
        }
    }

    private enqueue<T>(task: () => Promise<T>): Promise<T> {
        const run = this.queue.then(task);
        this.queue = run.catch(() => undefined);
        return run;
    }
}
