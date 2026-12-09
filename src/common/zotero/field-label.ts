/** Names that splitting the field's own name does not give. */
const LABELS: Readonly<Record<string, string>> = {
    abstractNote: "Abstract",
    annotationColor: "Color",
    annotationComment: "Comment",
    annotationPageLabel: "Page",
    annotationText: "Text",
    annotationType: "Type",
    callNumber: "Call number",
    publicationTitle: "Publication",
    parentItem: "Parent",
    relations: "Related",
    url: "URL",
};

/** A name for an item field, for the user: `abstractNote` is "Abstract". */
export function fieldLabel(field: string): string {
    const known = LABELS[field];
    if (known !== undefined) return known;
    // DOI, ISBN and the like.
    if (field === field.toUpperCase()) return field;
    const words = field.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
}
