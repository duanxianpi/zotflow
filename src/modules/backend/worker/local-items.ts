import {
    ITEM_TYPES_WITH_CREATORS,
    ITEM_TYPE_FIELDS,
} from "common/zotero/item-type-fields";

const WITH_CREATORS = new Set(ITEM_TYPES_WITH_CREATORS);

/** Annotation types whose JSON carries `annotationText`. */
const TEXT_ANNOTATIONS = new Set(["highlight", "underline"]);

/**
 * An item's data as the Web API sends it: desktop Zotero's Local API leaves
 * out the item type's own text fields when empty (and `tags` and `relations`
 * of an embedded note image), the Web API sends them. Filled in, a field the
 * user cleared comes back as `""`, not missing, so the sync sees no change
 * (decision of 2026-12-06). Zotero 10.0.10 sends the other fields below
 * itself; filling them in costs nothing and does not depend on its version.
 *
 * What is filled: the item type's own fields; `tags` and `relations`;
 * `creators` for types that have creators; `collections` for top-level
 * items; a note's `note`; an attachment's `note`, `contentType` and
 * `charset`; an annotation's `annotationComment` and `annotationPageLabel`,
 * and `annotationText` for highlights and underlines. Present values are
 * left alone. Returns a new object.
 */
export function fillOmittedFields(
    data: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
    const out: Record<string, unknown> = { ...data };
    const itemType = typeof data.itemType === "string" ? data.itemType : "";
    const fill = (field: string, empty: unknown) => {
        if (out[field] === undefined) out[field] = empty;
    };

    for (const field of ITEM_TYPE_FIELDS[itemType] ?? []) fill(field, "");
    fill("tags", []);
    fill("relations", {});
    if (WITH_CREATORS.has(itemType)) fill("creators", []);
    const isChild =
        typeof data.parentItem === "string" && data.parentItem !== "";
    if (!isChild && itemType !== "annotation") fill("collections", []);

    switch (itemType) {
        case "note":
            fill("note", "");
            break;
        case "attachment":
            fill("note", "");
            fill("contentType", "");
            fill("charset", "");
            break;
        case "annotation":
            fill("annotationComment", "");
            fill("annotationPageLabel", "");
            if (TEXT_ANNOTATIONS.has(String(data.annotationType))) {
                fill("annotationText", "");
            }
            break;
    }
    return out;
}
