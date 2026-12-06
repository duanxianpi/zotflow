import type {
    SettingDef,
    SettingsArea,
    SettingsSlice,
    SliceKeys,
} from "modules/settings/shared/slice-types";

/** Declare a module's slice; `V` names the values it holds. */
export function defineSlice<V extends object>(
    id: string,
    keys: SliceKeys<V>,
): SettingsSlice<V> {
    return { id, keys };
}

/** A setting of unknown type: any area, a secret included. */
export type AnySettingDef = Omit<SettingDef<unknown>, "area"> & {
    readonly area: SettingsArea;
};

/** The keys of a slice of unknown values. */
export function sliceDefs(
    slice: SettingsSlice<object>,
): [string, AnySettingDef][] {
    return Object.entries(slice.keys as Record<string, AnySettingDef>);
}

/** A key of some slice, as the store sees it. */
export interface IndexedKey {
    readonly sliceId: string;
    readonly area: SettingsArea;
    readonly def: AnySettingDef;
}

/**
 * Every key of `slices` by name. Keys share one namespace, so a key two
 * slices declare is a programming error and throws.
 */
export function indexKeys(
    slices: readonly SettingsSlice<object>[],
): ReadonlyMap<string, IndexedKey> {
    const index = new Map<string, IndexedKey>();
    for (const slice of slices) {
        for (const [key, def] of sliceDefs(slice)) {
            const taken = index.get(key);
            if (taken !== undefined) {
                throw new Error(
                    `Setting "${key}" is declared by both ${taken.sliceId} and ${slice.id}`,
                );
            }
            index.set(key, { sliceId: slice.id, area: def.area, def });
        }
    }
    return index;
}

type Kind = "string" | "number" | "boolean" | "array" | "object" | "other";

function kindOf(value: unknown): Kind {
    if (typeof value === "string") return "string";
    if (typeof value === "number") {
        return Number.isFinite(value) ? "number" : "other";
    }
    if (typeof value === "boolean") return "boolean";
    if (Array.isArray(value)) return "array";
    if (typeof value === "object" && value !== null) {
        const proto: unknown = Object.getPrototypeOf(value);
        return proto === Object.prototype || proto === null
            ? "object"
            : "other";
    }
    return "other";
}

/**
 * Whether a stored value can stand for this setting: the def's own check,
 * else the default's kind.
 */
export function isUsable(def: AnySettingDef, value: unknown): boolean {
    if (def.valid !== undefined) return def.valid(value);
    const kind = kindOf(def.default);
    return kind !== "other" && kindOf(value) === kind;
}

/** Structural equality of JSON-like values (what settings hold). */
export function sameValue(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    const kind = kindOf(a);
    if (kind !== kindOf(b)) return false;
    if (kind === "array") {
        const x = a as unknown[];
        const y = b as unknown[];
        return x.length === y.length && x.every((v, i) => sameValue(v, y[i]));
    }
    if (kind === "object") {
        const x = a as Record<string, unknown>;
        const y = b as Record<string, unknown>;
        const keys = Object.keys(x);
        return (
            keys.length === Object.keys(y).length &&
            keys.every(
                (k) =>
                    Object.prototype.hasOwnProperty.call(y, k) &&
                    sameValue(x[k], y[k]),
            )
        );
    }
    return false;
}
