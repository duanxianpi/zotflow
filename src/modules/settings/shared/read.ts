import { isUsable, sliceDefs } from "modules/settings/shared/slice";

import type { SettingsSlice } from "modules/settings/shared/slice-types";
import type { SecretReader } from "modules/settings/shared/open";

/** What the settings are read from. */
export interface StoredSettings {
    readonly shared: Readonly<Record<string, unknown>>;
    readonly device: Readonly<Record<string, unknown>>;
    readonly secret: SecretReader;
}

/** A slice's values, and the keys whose stored value could not be used. */
export interface ReadResult<V> {
    readonly values: Readonly<V>;
    /** Keys that fell back to their default because the stored value is unusable. */
    readonly unusable: readonly string[];
}

/**
 * A slice's values: the stored value where there is a usable one, the
 * default otherwise. A secret that is `null` or `""` counts as not stored.
 */
export function readSlice<V extends object>(
    slice: SettingsSlice<V>,
    stored: StoredSettings,
): ReadResult<V> {
    const values: Record<string, unknown> = {};
    const unusable: string[] = [];
    for (const [key, def] of sliceDefs(slice)) {
        let present = false;
        let value: unknown;
        if (def.area === "secret") {
            const secret = stored.secret(key);
            present = secret !== null && secret !== "";
            value = secret;
        } else {
            const source =
                def.area === "shared" ? stored.shared : stored.device;
            present = Object.prototype.hasOwnProperty.call(source, key);
            value = source[key];
        }
        if (!present) {
            values[key] = def.default;
        } else if (isUsable(def, value)) {
            values[key] = value;
        } else {
            values[key] = def.default;
            unusable.push(key);
        }
    }
    return { values: values as V, unusable };
}
