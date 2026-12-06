/**
 * The stored forms of settings: data.json and the device entry.
 *
 * data.json (shared, synced with the vault):
 *   `{ version: 2, settings: {…}, …other top-level keys }`
 * Version 1 is the 1.x format, `{ settings, customThemes, viewStates }`;
 * the oldest files are the flat settings object itself. Everything this
 * code does not own (other top-level keys, settings no slice declares) is
 * kept as it was read.
 *
 * Device entry (`app.saveLocalStorage(DEVICE_STORAGE_KEY)`, per vault and
 * device): `{ version: 1, values: {…} }`. Its presence is the marker that
 * this device's settings were set up: a vault whose data.json is current
 * but whose device entry is missing had its device settings reset.
 */

export const DATA_VERSION = 2;
export const DEVICE_STORAGE_KEY = "zotflow:device";
export const DEVICE_VERSION = 1;

export interface DataFile {
    /** Whether data.json held anything at all. */
    readonly existed: boolean;
    /** 0 when it did not exist; 1 for the 1.x formats. */
    readonly version: number;
    readonly settings: Readonly<Record<string, unknown>>;
    /** The other top-level keys, kept as they were. */
    readonly rest: Readonly<Record<string, unknown>>;
}

export interface DeviceFile {
    readonly existed: boolean;
    readonly values: Readonly<Record<string, unknown>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read data.json as `loadData()` returns it. */
export function parseDataFile(raw: unknown): DataFile {
    if (!isRecord(raw)) {
        return { existed: false, version: 0, settings: {}, rest: {} };
    }
    if (!isRecord(raw.settings)) {
        // The oldest format: the settings object itself.
        return { existed: true, version: 1, settings: raw, rest: {} };
    }
    const { version, settings, ...rest } = raw;
    return {
        existed: true,
        version: typeof version === "number" ? version : 1,
        settings,
        rest,
    };
}

/**
 * data.json after writing `patch` (shared settings): current version, the
 * other keys kept, and no secret in it.
 */
export function nextDataFile(
    file: DataFile,
    patch: Readonly<Record<string, unknown>>,
    secretKeys: ReadonlySet<string>,
): DataFile {
    const settings: Record<string, unknown> = { ...file.settings, ...patch };
    for (const key of secretKeys) delete settings[key];
    return { existed: true, version: DATA_VERSION, settings, rest: file.rest };
}

/** What `saveData()` gets. */
export function serializeDataFile(file: DataFile): Record<string, unknown> {
    return { ...file.rest, version: file.version, settings: file.settings };
}

/** Read the device entry as `loadLocalStorage()` returns it. */
export function parseDeviceFile(raw: unknown): DeviceFile {
    if (!isRecord(raw) || !isRecord(raw.values)) {
        return { existed: false, values: {} };
    }
    return { existed: true, values: raw.values };
}

/** What `saveLocalStorage()` gets. */
export function serializeDeviceFile(
    values: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
    return { version: DEVICE_VERSION, values };
}
