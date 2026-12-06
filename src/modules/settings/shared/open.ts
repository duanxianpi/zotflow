import { DATA_VERSION, nextDataFile } from "modules/settings/shared/files";

import type { DataFile, DeviceFile } from "modules/settings/shared/files";
import type { IndexedKey } from "modules/settings/shared/slice";

/** Reads one secret: `null` or `""` when there is none. */
export type SecretReader = (id: string) => string | null;

/** What opening the settings has to write, worked out from what is stored. */
export interface OpenPlan {
    /** data.json to save, or undefined to leave it as it is. */
    readonly data: DataFile | undefined;
    /** The device values, after any copy from data.json. */
    readonly deviceValues: Readonly<Record<string, unknown>>;
    /** Whether the device entry must be (re)written. */
    readonly saveDevice: boolean;
    /** Secrets moved out of data.json, to write into SecretStorage. */
    readonly secrets: readonly (readonly [id: string, value: string])[];
    /** Device keys copied from a 1.x data.json. */
    readonly copiedDeviceKeys: readonly string[];
    /** This device's settings were lost: data.json is current, the device entry is not there. */
    readonly deviceReset: boolean;
}

/**
 * The upgrade and repair steps when the settings open:
 *
 * - From a 1.x data.json, each declared device key that data.json still
 *   holds is copied to this device. data.json keeps the old value (other
 *   devices may not have upgraded yet); it is never written again.
 * - A declared secret still in data.json moves to SecretStorage, unless
 *   SecretStorage already has one; either way data.json loses it.
 * - data.json is rewritten at the current version when it is older or
 *   holds a secret, so a later missing device entry can be told apart from
 *   an upgrade.
 * - A missing device entry next to a current data.json is a reset: the
 *   device keys start from their defaults, and the caller says so.
 */
export function planOpen(
    data: DataFile,
    device: DeviceFile,
    readSecret: SecretReader,
    index: ReadonlyMap<string, IndexedKey>,
): OpenPlan {
    const secretKeys = new Set<string>();
    const secrets: [string, string][] = [];
    const deviceValues: Record<string, unknown> = { ...device.values };
    const copiedDeviceKeys: string[] = [];
    const legacy = data.existed && data.version < DATA_VERSION;
    let hasDeviceKeys = false;
    let holdsSecret = false;

    for (const [key, { area }] of index) {
        if (area === "secret") {
            secretKeys.add(key);
            if (!Object.prototype.hasOwnProperty.call(data.settings, key)) {
                continue;
            }
            holdsSecret = true;
            const stored = data.settings[key];
            const current = readSecret(key);
            if (
                typeof stored === "string" &&
                stored !== "" &&
                (current === null || current === "")
            ) {
                secrets.push([key, stored]);
            }
        } else if (area === "device") {
            hasDeviceKeys = true;
            if (
                legacy &&
                !Object.prototype.hasOwnProperty.call(deviceValues, key) &&
                Object.prototype.hasOwnProperty.call(data.settings, key)
            ) {
                deviceValues[key] = data.settings[key];
                copiedDeviceKeys.push(key);
            }
        }
    }

    const rewrite = legacy || holdsSecret;
    return {
        data: rewrite ? nextDataFile(data, {}, secretKeys) : undefined,
        deviceValues,
        saveDevice: !device.existed || copiedDeviceKeys.length > 0,
        secrets,
        copiedDeviceKeys,
        deviceReset:
            !device.existed && data.existed && !legacy && hasDeviceKeys,
    };
}
