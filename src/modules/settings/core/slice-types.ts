/**
 * Settings slices (architecture decision 9).
 *
 * Each module declares the settings it owns as one slice in its own
 * `main/settings.ts`: every key with its default, the store it lives in and,
 * where the default's type is not enough, how to tell a usable stored value.
 * Keys share one namespace across slices (they are the keys of data.json's
 * `settings` object and the ids in SecretStorage), so two slices never
 * declare the same key.
 */

/**
 * Where a setting lives:
 * - `shared`: data.json, synced with the vault;
 * - `device`: this vault on this device only (Obsidian's localStorage);
 * - `secret`: Obsidian's SecretStorage, never in data.json.
 */
export type SettingsArea = "shared" | "device" | "secret";

/** One setting: its store, its default, and what a stored value must be. */
export type SettingDef<T> = {
    /** Only strings can be secrets: SecretStorage holds strings. */
    readonly area: T extends string ? SettingsArea : "shared" | "device";
    readonly default: T;
    /**
     * Whether a stored value can be used. Without it, a value is usable
     * when it has the default's kind (string, finite number, boolean,
     * array, plain object).
     */
    readonly valid?: (value: unknown) => value is T;
};

/** The keys of a slice, typed by its values. */
export type SliceKeys<V> = { readonly [K in keyof V]: SettingDef<V[K]> };

/** A module's settings: its id (for logs) and its keys. */
export interface SettingsSlice<V extends object> {
    readonly id: string;
    readonly keys: SliceKeys<V>;
}

/** The values a slice declares. */
export type SliceValues<S> = S extends SettingsSlice<infer V> ? V : never;
