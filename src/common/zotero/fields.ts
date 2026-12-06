import { BASE_FIELD_MAP } from "common/zotero/base-fields";

/** Any Zotero item `data` object: only `itemType` is required. */
export interface ZoteroFieldSource {
    itemType: string;
}

/**
 * Read a field the way Zotero's `getField(field, false, true)` does: a base
 * field (`title`, `date`, `publicationTitle`, …) falls back to the
 * type-specific field that stands in for it, so a case's `title` resolves to
 * `caseName` and a book section's `publicationTitle` to `bookTitle`.
 *
 * Returns `undefined` when neither holds a non-empty string.
 */
export function getField<T extends ZoteroFieldSource>(
    data: T,
    field: string,
): string | undefined {
    const record = data as unknown as Record<string, unknown>;
    const direct = record[field];
    if (typeof direct === "string" && direct !== "") return direct;

    const mapped = BASE_FIELD_MAP[data.itemType]?.[field];
    if (mapped === undefined) return undefined;
    const value = record[mapped];
    return typeof value === "string" && value !== "" ? value : undefined;
}
